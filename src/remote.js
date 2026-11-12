// Acesso pelo celular: um servidor HTTP na rede (Wi-Fi ou Tailscale) que serve uma página
// e uma API pequena para ver os agentes, responder aprovações e perguntas e mandar pedidos.
// Toda chamada à API precisa do token de pareamento (Authorization: Bearer). Os arquivos
// da página não têm dados e são públicos. Nada passa por servidor de terceiros.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const BODY_MAX = 256 * 1024;
const KEEPALIVE_MS = 20000;
const FAIL_WINDOW_MS = 10 * 60 * 1000;
const FAIL_MAX = 20; // tentativas com token errado por endereço, na janela acima

const newToken = () => crypto.randomBytes(24).toString('base64url');

// Endereços IPv4 da máquina na rede. O Tailscale usa a faixa 100.64.0.0/10.
function addresses() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      const [x, y] = a.address.split('.').map(Number);
      const tailscale = x === 100 && y >= 64 && y <= 127;
      if (!tailscale && a.address.startsWith('169.254.')) continue; // sem DHCP, não serve
      // Pontes de VM e do compartilhamento de internet (bridge, vmnet, utun) não chegam ao celular.
      if (!tailscale && process.platform === 'darwin' && !/^en\d+$/.test(name)) continue;
      out.push({ address: a.address, iface: name, kind: tailscale ? 'tailscale' : 'lan' });
    }
  }
  return out.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'lan' ? -1 : 1));
}

const sameToken = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
};

const PAGE_HEADERS = {
  'Content-Security-Policy':
    "default-src 'self'; img-src 'self' data: blob:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

// files: { '/caminho-publicado': '/caminho/no/disco' }. api: funções do app (ver main.js).
function createRemote({ files, api }) {
  let server = null;
  let token = null;
  let port = null;
  const streams = new Set();
  const failures = new Map(); // endereço -> [horários das tentativas erradas]

  function blocked(ip) {
    const now = Date.now();
    const recent = (failures.get(ip) || []).filter((at) => now - at < FAIL_WINDOW_MS);
    failures.set(ip, recent);
    return recent.length >= FAIL_MAX;
  }

  function authorized(req) {
    const m = String(req.headers.authorization || '').match(/^Bearer (.+)$/);
    return !!(token && m && sameToken(m[1], token));
  }

  const json = (res, status, data) =>
    res
      .writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...PAGE_HEADERS })
      .end(JSON.stringify(data));

  function readBody(req) {
    return new Promise((resolve, reject) => {
      let body = '';
      req.setEncoding('utf8');
      req.on('data', (chunk) => {
        body += chunk;
        if (body.length > BODY_MAX) {
          reject(new Error('too large'));
          req.destroy();
        }
      });
      req.on('end', () => {
        try {
          resolve(body ? JSON.parse(body) : {});
        } catch {
          reject(new Error('invalid json'));
        }
      });
      req.on('error', reject);
    });
  }

  function serveFile(res, pathname) {
    const file = files[pathname === '/' ? '/index.html' : pathname];
    if (!file) return false;
    fs.readFile(file, (err, data) => {
      if (err) return res.writeHead(404).end();
      res
        .writeHead(200, { 'Content-Type': TYPES[path.extname(pathname)] || TYPES['.html'], 'Cache-Control': 'no-cache', ...PAGE_HEADERS })
        .end(data);
    });
    return true;
  }

  function openStream(req, res) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
      ...PAGE_HEADERS,
    });
    res.write(': hello\n\n');
    const timer = setInterval(() => res.write(': ping\n\n'), KEEPALIVE_MS);
    const entry = { res, timer };
    streams.add(entry);
    const done = () => {
      clearInterval(timer);
      streams.delete(entry);
    };
    req.on('close', done);
    res.on('error', done);
  }

  // Rotas da API: [método, padrão, função(match, body)].
  const routes = [
    ['GET', /^\/api\/hello$/, () => api.hello()],
    ['GET', /^\/api\/state$/, () => api.state()],
    ['GET', /^\/api\/agents\/([\w-]+)$/, (m) => api.agent(m[1])],
    ['POST', /^\/api\/agents\/([\w-]+)\/choose$/, (m, b) => api.choose(m[1], Number(b.option))],
    ['POST', /^\/api\/agents\/([\w-]+)\/keys$/, (m, b) => api.keys(m[1], b)],
    ['POST', /^\/api\/agents\/([\w-]+)\/message$/, (m, b) => api.message(m[1], String(b.text || ''))],
    ['POST', /^\/api\/agents\/([\w-]+)\/start$/, (m, b) => api.start(m[1], !!b.resume)],
    ['POST', /^\/api\/agents\/([\w-]+)\/stop$/, (m) => api.stop(m[1])],
    ['GET', /^\/api\/boards$/, () => api.boards()],
    ['POST', /^\/api\/boards\/start$/, (_m, b) => api.startCard(String(b.cwd || ''), String(b.id || ''))],
  ];

  async function handle(req, res) {
    const { pathname } = new URL(req.url, 'http://x');
    if (!pathname.startsWith('/api/')) {
      if (req.method === 'GET' && serveFile(res, pathname)) return;
      return res.writeHead(404).end();
    }
    const ip = req.socket.remoteAddress || '';
    if (blocked(ip)) return json(res, 429, { error: 'tooManyAttempts' });
    if (!authorized(req)) {
      failures.get(ip).push(Date.now());
      return json(res, 401, { error: 'unauthorized' });
    }
    if (req.method === 'GET' && pathname === '/api/events') return openStream(req, res);
    for (const [method, pattern, run] of routes) {
      const m = pathname.match(pattern);
      if (!m) continue;
      if (req.method !== method) return json(res, 405, { error: 'method' });
      try {
        const body = method === 'POST' ? await readBody(req) : {};
        const result = await run(m, body);
        if (result === null || result === undefined) return json(res, 404, { error: 'notFound' });
        return json(res, result.error ? 400 : 200, result);
      } catch (err) {
        console.warn('[celular] falha na API', pathname, err.message);
        return json(res, 500, { error: 'failed' });
      }
    }
    return json(res, 404, { error: 'notFound' });
  }

  function start(options) {
    stop();
    token = options.token;
    return new Promise((resolve) => {
      const s = http.createServer((req, res) => {
        handle(req, res).catch((err) => {
          console.warn('[celular] falha', err.message);
          if (!res.headersSent) res.writeHead(500).end();
        });
      });
      s.on('error', (err) => {
        console.warn('[celular] servidor indisponível', err.message);
        if (server === s) server = null;
        port = null;
        resolve({ error: err.code === 'EADDRINUSE' ? 'portInUse' : 'failed' });
      });
      s.listen(options.port, options.host || '0.0.0.0', () => {
        server = s;
        port = s.address().port;
        resolve({ port });
      });
    });
  }

  function stop() {
    for (const { res, timer } of streams) {
      clearInterval(timer);
      res.end();
    }
    streams.clear();
    server?.close();
    server = null;
    port = null;
  }

  // Troca o token: quem estava conectado perde o acesso na hora.
  function setToken(next) {
    token = next;
    for (const { res, timer } of streams) {
      clearInterval(timer);
      res.end();
    }
    streams.clear();
  }

  function broadcast(event, data) {
    if (!streams.size) return;
    const chunk = `event: ${event}\ndata: ${JSON.stringify(data ?? null)}\n\n`;
    for (const { res } of streams) res.write(chunk);
  }

  return {
    start,
    stop,
    setToken,
    broadcast,
    running: () => !!server,
    port: () => port,
    clients: () => streams.size,
  };
}

module.exports = { createRemote, addresses, newToken };
