const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const MAX_BYTES = 100 * 1024 * 1024;
const TTL_MS = 15 * 60 * 1000;
const publicDir = path.join(__dirname, 'public');
const transfers = new Map();

const json = (res, status, body) => {
  const data = Buffer.from(JSON.stringify(body));
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': data.length,
    'Cache-Control': 'no-store',
  });
  res.end(data);
};

const makeCode = () => {
  let code;
  do code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  while (transfers.has(code));
  return code;
};

const safeFilename = (name) => {
  const decoded = decodeURIComponent(name || 'download.bin');
  return path.basename(decoded).replace(/[\r\n"\\]/g, '_').slice(0, 180) || 'download.bin';
};

const cleanup = () => {
  const now = Date.now();
  for (const [code, transfer] of transfers) {
    if (transfer.expiresAt <= now) transfers.delete(code);
  }
};
setInterval(cleanup, 60_000).unref();

function serveStatic(req, res) {
  const pathname = new URL(req.url, 'http://localhost').pathname;
  const vendor = {
    '/vendor/qrcode.js': path.join(__dirname, 'node_modules', 'qrcode-generator', 'dist', 'qrcode.js'),
    '/vendor/jsQR.js': path.join(__dirname, 'node_modules', 'jsqr', 'dist', 'jsQR.js'),
  };
  if (vendor[pathname]) {
    fs.readFile(vendor[pathname], (error, data) => {
      if (error) return res.writeHead(404).end('Run npm install');
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' }); res.end(data);
    });
    return;
  }
  const requested = pathname === '/' ? 'index.html' : pathname.slice(1);
  const fullPath = path.resolve(publicDir, requested);
  if (!fullPath.startsWith(publicDir + path.sep) && fullPath !== path.join(publicDir, 'index.html')) {
    res.writeHead(403).end('Forbidden');
    return;
  }
  fs.readFile(fullPath, (error, data) => {
    if (error) {
      res.writeHead(404).end('Not found');
      return;
    }
    const ext = path.extname(fullPath);
    const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8' };
    res.writeHead(200, { 'Content-Type': types[ext] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
}

const server = http.createServer((req, res) => {
  cleanup();
  const url = new URL(req.url, 'http://localhost');

  if (req.method === 'POST' && url.pathname === '/api/transfers') {
    const declared = Number(req.headers['content-length'] || 0);
    if (declared > MAX_BYTES) return json(res, 413, { error: 'ファイルは100MB以下にしてください。' });

    const chunks = [];
    let size = 0;
    let stopped = false;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BYTES) {
        stopped = true;
        json(res, 413, { error: 'ファイルは100MB以下にしてください。' });
        req.destroy();
      } else chunks.push(chunk);
    });
    req.on('end', () => {
      if (stopped) return;
      if (!size) return json(res, 400, { error: '送信するデータが空です。' });
      const code = makeCode();
      const filename = safeFilename(req.headers['x-file-name']);
      const expiresAt = Date.now() + TTL_MS;
      transfers.set(code, {
        data: Buffer.concat(chunks), filename, type: req.headers['content-type'] || 'application/octet-stream', expiresAt,
      });
      json(res, 201, { code, filename, size, expiresAt });
    });
    req.on('error', () => { if (!res.headersSent) json(res, 400, { error: 'アップロードに失敗しました。' }); });
    return;
  }

  const match = url.pathname.match(/^\/api\/transfers\/(\d{6})$/);
  if (match && req.method === 'GET') {
    const transfer = transfers.get(match[1]);
    if (!transfer) return json(res, 404, { error: 'コードが違うか、保存期限が切れています。' });
    transfers.delete(match[1]);
    res.writeHead(200, {
      'Content-Type': transfer.type,
      'Content-Length': transfer.data.length,
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(transfer.filename)}`,
      'X-File-Name': encodeURIComponent(transfer.filename),
      'Cache-Control': 'no-store',
    });
    res.end(transfer.data);
    return;
  }

  if (url.pathname.startsWith('/api/')) return json(res, 404, { error: 'Not found' });
  serveStatic(req, res);
});

server.listen(PORT, HOST, () => {
  console.log(`CodeSend: http://localhost:${PORT}`);
  for (const addresses of Object.values(os.networkInterfaces())) {
    for (const address of addresses || []) {
      if (address.family === 'IPv4' && !address.internal) console.log(`LAN:      http://${address.address}:${PORT}`);
    }
  }
});

module.exports = { server, MAX_BYTES, TTL_MS };
