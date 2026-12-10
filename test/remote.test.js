const test = require('node:test');
const assert = require('node:assert');
const { createRemote, newToken, newId, proof } = require('../src/remote');
const rtc = require('../src/remote/rtc');

const FPS = { phoneFp: 'sha-256 AA:BB', macFp: 'sha-256 CC:DD' };

function setup() {
  const calls = [];
  const sent = []; // [key, mensagem]
  const dropped = [];
  const api = {
    hello: () => ({ me: { name: 'Me' } }),
    state: () => ({ agents: [] }),
    agent: (id) => (id === 'a1' ? { agent: { id } } : null),
    choose: (id, n) => (calls.push(['choose', id, n]), { ok: true }),
    keys: (id, b) => (calls.push(['keys', id, b]), { ok: true }),
    message: (id, text) => (text ? { ok: true } : { error: 'empty' }),
    start: () => ({ ok: true }),
    stop: () => ({ ok: true }),
    form: () => ({ offices: [] }),
    create: (b) => (calls.push(['create', b]), { ok: true, id: 'a2' }),
    profile: (id) => (id === 'a1' ? { name: 'Ana' } : null),
    update: (id, b) => (calls.push(['update', id, b]), { ok: true }),
    extensions: () => ({ items: [{ id: 'tasks', phone: true }] }),
    extUi: (id, have) => (id === 'tasks' ? (have === 'h1' ? { hash: 'h1' } : { hash: 'h1', files: { js: '', css: '', strings: {} } }) : { error: 'extOff' }),
    extCall: (id, name, args) => (calls.push(['extCall', id, name, args]), { value: args.length }),
  };
  const remote = createRemote({ api, send: (key, text) => sent.push([key, JSON.parse(text)]), drop: (key) => dropped.push(key) });
  const token = newToken();
  remote.setToken(token);
  const last = (key) => sent.filter(([k]) => k === key).at(-1)?.[1];

  // Abre um canal e faz o aperto de mão com o token dado. Devolve o que o Mac respondeu.
  function pairPhone(key, withToken = token, fps = FPS) {
    remote.connect(key, FPS);
    const hi = last(key);
    const nonce = newId(20);
    const parts = [hi.nonce, nonce, fps.phoneFp, fps.macFp];
    remote.message(key, JSON.stringify({ t: 'auth', nonce, proof: proof(withToken, 'phone', ...parts) }));
    return { reply: last(key), macProof: proof(withToken, 'mac', ...parts) };
  }

  async function request(key, method, path, body) {
    const id = Math.floor(Math.random() * 1e9);
    remote.message(key, JSON.stringify({ t: 'req', id, method, path, body }));
    await new Promise((r) => setImmediate(r));
    return sent.find(([k, m]) => k === key && m.t === 'res' && m.id === id)?.[1];
  }

  return { remote, token, calls, sent, dropped, last, pairPhone, request };
}

test('o celular com o token entra e o Mac prova que também sabe o token', () => {
  const { pairPhone, remote } = setup();
  const { reply, macProof } = pairPhone('p1');
  assert.equal(reply.t, 'ok');
  assert.equal(reply.proof, macProof);
  assert.equal(remote.clients(), 1);
});

test('token errado não entra', async () => {
  const { pairPhone, remote, dropped, request } = setup();
  const { reply } = pairPhone('p1', newToken());
  assert.equal(reply.t, 'denied');
  assert.equal(remote.clients(), 0);
  assert.equal(await request('p1', 'GET', '/api/state'), undefined);
  await new Promise((r) => setTimeout(r, 600));
  assert.deepEqual(dropped, ['p1']);
});

test('fingerprints diferentes (alguém no meio) não entram', () => {
  const { pairPhone } = setup();
  const { reply } = pairPhone('p1', undefined, { phoneFp: 'sha-256 EE:FF', macFp: FPS.macFp });
  assert.equal(reply.t, 'denied');
});

test('antes de autenticar, qualquer outra mensagem derruba o canal', () => {
  const { remote, dropped } = setup();
  remote.connect('p1', FPS);
  remote.message('p1', JSON.stringify({ t: 'req', id: 1, method: 'GET', path: '/api/state' }));
  assert.deepEqual(dropped, ['p1']);
});

test('rotas chamam a API com os parâmetros certos', async () => {
  const { pairPhone, request, calls } = setup();
  pairPhone('p1');
  const state = await request('p1', 'GET', '/api/state');
  assert.equal(state.status, 200);
  assert.deepEqual(state.data, { agents: [] });
  assert.equal((await request('p1', 'POST', '/api/agents/a1/choose', { option: 2 })).status, 200);
  assert.equal((await request('p1', 'POST', '/api/agents/a1/keys', { key: 'esc' })).status, 200);
  assert.deepEqual(calls, [
    ['choose', 'a1', 2],
    ['keys', 'a1', { key: 'esc' }],
  ]);
  assert.equal((await request('p1', 'GET', '/api/agents/nope')).status, 404);
  const bad = await request('p1', 'POST', '/api/agents/a1/message', { text: '' });
  assert.equal(bad.status, 400);
  assert.deepEqual(bad.data, { error: 'empty' });
  assert.equal((await request('p1', 'GET', '/api/agents/a1/choose')).status, 405);
});

test('contratar e editar agente: GET e POST no mesmo caminho', async () => {
  const { pairPhone, request, calls } = setup();
  pairPhone('p1');
  assert.equal((await request('p1', 'GET', '/api/form')).status, 200);
  assert.deepEqual((await request('p1', 'GET', '/api/agents/a1/profile')).data, { name: 'Ana' });
  assert.equal((await request('p1', 'POST', '/api/agents/a1/profile', { name: 'Bia' })).status, 200);
  assert.deepEqual((await request('p1', 'POST', '/api/agents', { name: 'Caio', cwd: '/x' })).data, { ok: true, id: 'a2' });
  assert.deepEqual(calls, [
    ['update', 'a1', { name: 'Bia' }],
    ['create', { name: 'Caio', cwd: '/x' }],
  ]);
  assert.equal((await request('p1', 'GET', '/api/agents/nope/profile')).status, 404);
  assert.equal((await request('p1', 'POST', '/api/form')).status, 405);
});

test('extensões: lista, tela do celular e chamadas', async () => {
  const { pairPhone, request, calls } = setup();
  pairPhone('p1');
  assert.deepEqual((await request('p1', 'GET', '/api/extensions')).data, { items: [{ id: 'tasks', phone: true }] });
  assert.equal((await request('p1', 'POST', '/api/extensions/ui', { id: 'tasks' })).data.files.js, '');
  assert.deepEqual((await request('p1', 'POST', '/api/extensions/ui', { id: 'tasks', have: 'h1' })).data, { hash: 'h1' });
  assert.equal((await request('p1', 'POST', '/api/extensions/ui', { id: 'nope' })).status, 400);
  assert.deepEqual((await request('p1', 'POST', '/api/extensions/call', { id: 'tasks', name: 'board', args: ['/p', 1] })).data, { value: 2 });
  await request('p1', 'POST', '/api/extensions/call', { id: 'tasks', name: 'x', args: 'not a list' });
  assert.deepEqual(calls, [
    ['extCall', 'tasks', 'board', ['/p', 1]],
    ['extCall', 'tasks', 'x', []],
  ]);
});

test('trocar o token derruba quem estava conectado', () => {
  const { pairPhone, remote, last, dropped } = setup();
  pairPhone('p1');
  remote.setToken(newToken());
  assert.equal(last('p1').t, 'denied');
  assert.deepEqual(dropped, ['p1']);
  assert.equal(remote.clients(), 0);
});

test('eventos chegam só para quem autenticou', () => {
  const { pairPhone, remote, last } = setup();
  pairPhone('p1');
  remote.connect('p2', FPS);
  remote.broadcast('screen', { id: 'a1' });
  assert.deepEqual(last('p1'), { t: 'event', event: 'screen', data: { id: 'a1' } });
  assert.equal(last('p2').t, 'hi');
});

test('o fingerprint sai do SDP', () => {
  const sdp = 'v=0\r\na=group:BUNDLE 0\r\na=fingerprint:SHA-256 ab:cd:ef\r\nm=application 9\r\n';
  assert.equal(rtc.fingerprint(sdp), 'sha-256 AB:CD:EF');
  assert.equal(rtc.fingerprint('v=0'), '');
});

test('mensagens grandes vão em pedaços e voltam inteiras', () => {
  const listeners = [];
  const wire = [];
  const channel = { readyState: 'open', send: (s) => wire.push(s), addEventListener: (_e, fn) => listeners.push(fn) };
  const got = [];
  const f = rtc.framer(channel, (text) => got.push(text));
  const big = JSON.stringify({ screen: 'x'.repeat(50000) });
  f.send('{"t":"hi"}');
  f.send(big);
  assert.ok(wire.length > 2);
  for (const data of wire.reverse()) listeners[0]({ data }); // fora de ordem também
  assert.deepEqual(got.sort(), [big, '{"t":"hi"}'].sort());
});
