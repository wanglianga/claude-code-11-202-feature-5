#!/usr/bin/env node
/**
 * 换图交接页验收代理（仅 Node 标准库）。
 *
 * 在静态站点之上，为“按签发顺序任选较早/较晚两份公众图”的交接页提供：
 *   - delay  ：匹配 handover/ URL 子串的响应延迟 N ms（可 once=false 持续生效）；
 *           用于制造“一侧或清单仍在准备”的观察窗，验证准备中提示与前一对清单/高亮不残留；
 *   - reset  ：清除全部延迟规则与请求记录；
 *   - requests：读取实际发出的数据请求与实际字节、时点。
 *
 * 用法：node verify/handover-proxy.cjs [--port=8101] [--root=dist]
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const args = process.argv.slice(2);
const port = Number((args.find((a) => a.startsWith('--port=')) || '--port=8101').split('=')[1]);
const rootArg = (args.find((a) => a.startsWith('--root=')) || '--root=dist').split('=')[1];
const ROOT = path.resolve(process.cwd(), rootArg);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const state = { delays: [], requests: [], seq: 0 };

function json(res, obj, status = 200) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': body.length, 'Cache-Control': 'no-store' });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => { data += c; });
    req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch { resolve({}); } });
  });
}

function delayFor(pathname) {
  return state.delays.find((d) => pathname.includes(d.match) && !(d.once && d.used));
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
  const pathname = u.pathname;

  if (pathname === '/__ctrl/reset' && req.method === 'POST') {
    state.delays = []; state.requests = [];
    return json(res, { ok: true });
  }
  if (pathname === '/__ctrl/delay' && req.method === 'POST') {
    const body = await readBody(req);
    const rule = { id: `d${++state.seq}`, match: String(body.match || ''), ms: Number(body.ms || 0), once: body.once !== false, used: false };
    state.delays.push(rule);
    return json(res, { ok: true, id: rule.id, rule: { match: rule.match, ms: rule.ms, once: rule.once } });
  }
  if (pathname === '/__ctrl/requests' && req.method === 'GET') {
    return json(res, { requests: state.requests });
  }
  if (pathname === '/__ctrl/state' && req.method === 'GET') {
    return json(res, { delays: state.delays, requestCount: state.requests.length });
  }

  const entry = { id: ++state.seq, path: pathname, startWall: Date.now(), startHr: process.hrtime.bigint() };
  const d = delayFor(pathname);
  if (d) {
    d.used = true;
    entry.delayedMs = d.ms;
    await new Promise((r) => setTimeout(r, d.ms));
  }

  let rel = decodeURIComponent(pathname).replace(/^\/+/, '');
  if (rel === '') rel = 'index.html';
  const target = path.join(ROOT, rel);
  fs.stat(target, (err, st) => {
    if (err || !st.isFile()) {
      state.requests.push({ ...entry, status: 404, bytes: 0, durMs: Number(process.hrtime.bigint() - entry.startHr) / 1e6 });
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('not found: ' + rel);
      return;
    }
    fs.readFile(target, (e, buf) => {
      if (e) { res.writeHead(500); return res.end('read error'); }
      const ext = path.extname(target).toLowerCase();
      const headers = { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Content-Length': buf.length };
      if (rel.startsWith('data/')) headers['Cache-Control'] = 'no-store';
      res.writeHead(200, headers);
      res.end(buf);
      const durMs = Number(process.hrtime.bigint() - entry.startHr) / 1e6;
      state.requests.push({ ...entry, status: 200, bytes: buf.length, durMs, pathname: pathname, isData: pathname.includes('/data/') });
    });
  });
});

server.listen(port, '127.0.0.1', () => {
  console.log(`HANDOVER_PROXY_READY http://127.0.0.1:${port} root=${ROOT}`);
});

function shutdown() { server.close(() => process.exit(0)); }
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
