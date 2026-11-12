const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createRemote, newToken } = require('../src/remote');

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mo-remote-'));
  fs.writeFileSync(path.join(dir, 'index.html'), '<h1>hi</h1>');
  const calls = [];
  const api = {
    hello: () => ({ me: { name: 'Me' } }),
    state: () => ({ agents: [] }),
    agent: (id) => (id === 'a1' ? { agent: { id } } : null),
    choose: (id, n) => (calls.push(['choose', id, n]), { ok: true }),
    keys: (id, b) => (calls.push(['keys', id, b]), { ok: true }),
    message: (id, text) => (text ? { ok: true } : { error: 'empty' }),
    start: () => ({ ok: true }),
    stop: () => ({ ok: true }),
    boards: () => ({ offices: [] }),
    startCard: () => ({ ok: true }),
  };
  const token = newToken();
  const remote = createRemote({ files: { '/index.html': path.join(dir, 'index.html') }, api });
  return { remote, token, calls };
}

async function withServer(fn) {
  const ctx = setup();
  const { port } = await ctx.remote.start({ port: 0, token: ctx.token });
  const base = `http://127.0.0.1:${port}`;
  const call = (p, { auth = ctx.token, body } = {}) =>
    fetch(base + p, {
      method: body ? 'POST' : 'GET',
      headers: { ...(auth ? { Authorization: `Bearer ${auth}` } : {}), 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
  try {
    await fn({ ...ctx, base, call });
  } finally {
    ctx.remote.stop();
  }
}

test('a página é pública e a API pede o token', async () => {
  await withServer(async ({ call }) => {
    const page = await call('/', { auth: null });
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-security-policy'), /default-src 'self'/);
    assert.equal((await call('/../../etc/passwd', { auth: null })).status, 404);
    assert.equal((await call('/api/state', { auth: null })).status, 401);
    assert.equal((await call('/api/state', { auth: 'wrong' })).status, 401);
    const ok = await call('/api/state');
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { agents: [] });
  });
});

test('rotas chamam a API com os parâmetros certos', async () => {
  await withServer(async ({ call, calls }) => {
    assert.equal((await call('/api/agents/a1/choose', { body: { option: 2 } })).status, 200);
    assert.equal((await call('/api/agents/a1/keys', { body: { key: 'esc' } })).status, 200);
    assert.deepEqual(calls, [
      ['choose', 'a1', 2],
      ['keys', 'a1', { key: 'esc' }],
    ]);
    assert.equal((await call('/api/agents/nope')).status, 404);
    const bad = await call('/api/agents/a1/message', { body: { text: '' } });
    assert.equal(bad.status, 400);
    assert.deepEqual(await bad.json(), { error: 'empty' });
    assert.equal((await call('/api/agents/a1/choose')).status, 405); // GET numa rota de POST
  });
});

test('trocar o token derruba o acesso antigo', async () => {
  await withServer(async ({ remote, call, token }) => {
    assert.equal((await call('/api/hello')).status, 200);
    const next = newToken();
    remote.setToken(next);
    assert.equal((await call('/api/hello', { auth: token })).status, 401);
    assert.equal((await call('/api/hello', { auth: next })).status, 200);
  });
});

test('bloqueia depois de muitas tentativas com token errado', async () => {
  await withServer(async ({ call }) => {
    for (let i = 0; i < 20; i++) await call('/api/state', { auth: 'wrong' });
    assert.equal((await call('/api/state')).status, 429);
  });
});

test('eventos chegam pelo canal ao vivo', async () => {
  await withServer(async ({ remote, base, token }) => {
    const ctl = new AbortController();
    const res = await fetch(`${base}/api/events`, { headers: { Authorization: `Bearer ${token}` }, signal: ctl.signal });
    assert.equal(res.status, 200);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let text = '';
    while (!text.includes('hello')) text += decoder.decode((await reader.read()).value);
    assert.equal(remote.clients(), 1);
    remote.broadcast('screen', { id: 'a1' });
    while (!text.includes('event: screen')) text += decoder.decode((await reader.read()).value);
    assert.match(text, /event: screen\ndata: {"id":"a1"}\n\n/);
    ctl.abort();
  });
});
