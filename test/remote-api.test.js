const test = require('node:test');
const assert = require('node:assert');
const { createRemoteApi } = require('../src/remote-api');

function setup() {
  const calls = [];
  const api = {
    hello: () => ({ me: { name: 'Me' } }),
    state: () => ({ agents: [] }),
    agent: (id) => (id === 'a1' ? { agent: { id } } : null),
    choose: (id, n, text) => (calls.push(['choose', id, n, text]), { ok: true }),
    keys: (id, b) => (calls.push(['keys', id, b]), { ok: true }),
    message: (id, text) => (text ? { ok: true } : { error: 'empty' }),
    start: () => ({ ok: true }),
    stop: () => {
      throw new Error('boom');
    },
    form: () => ({ offices: [] }),
    create: (b) => (calls.push(['create', b]), { ok: true, id: 'a2' }),
    profile: (id) => (id === 'a1' ? { name: 'Ana' } : null),
    update: (id, b) => (calls.push(['update', id, b]), { ok: true }),
    extensions: () => ({ items: [{ id: 'tasks', phone: true }] }),
    extUi: (id, have) => (id === 'tasks' ? (have === 'h1' ? { hash: 'h1' } : { hash: 'h1', files: { js: '', css: '', strings: {} } }) : { error: 'extOff' }),
    extCall: (id, name, args) => (calls.push(['extCall', id, name, args]), { value: args.length }),
    extEnable: (id, on) => (calls.push(['extEnable', id, on]), id === 'remote' ? { error: 'self' } : { ok: true }),
    extUninstall: (id) => (calls.push(['extUninstall', id]), id ? { ok: true } : null),
    extUpdate: (id) => (calls.push(['extUpdate', id]), { ok: true }),
    extCheck: () => (calls.push(['extCheck']), { ok: true }),
  };
  return { dispatch: createRemoteApi(api, { log: () => {} }), calls };
}

test('routes call the API with the right parameters', async () => {
  const { dispatch, calls } = setup();
  assert.deepEqual(await dispatch('GET', '/api/state'), { status: 200, data: { agents: [] } });
  assert.equal((await dispatch('POST', '/api/agents/a1/choose', { option: 2 })).status, 200);
  assert.equal((await dispatch('POST', '/api/agents/a1/keys', { key: 'esc' })).status, 200);
  assert.deepEqual(calls, [
    ['choose', 'a1', 2, ''],
    ['keys', 'a1', { key: 'esc' }],
  ]);
  assert.equal((await dispatch('GET', '/api/agents/nope')).status, 404);
  assert.deepEqual(await dispatch('POST', '/api/agents/a1/message', { text: '' }), { status: 400, data: { error: 'empty' } });
  assert.equal((await dispatch('GET', '/api/agents/a1/choose')).status, 405);
  assert.equal((await dispatch('GET', '/api/nope')).status, 404);
  assert.deepEqual(await dispatch('POST', '/api/agents/a1/stop'), { status: 500, data: { error: 'failed' } });
});

test('the phone page UI and notifications are not the app API (the Remote extension has them)', async () => {
  const { dispatch } = setup();
  assert.equal((await dispatch('POST', '/api/ui', {})).status, 404);
  assert.equal((await dispatch('POST', '/api/push', {})).status, 404);
});

test('hire and edit an agent: GET and POST on the same path', async () => {
  const { dispatch, calls } = setup();
  assert.equal((await dispatch('GET', '/api/form')).status, 200);
  assert.deepEqual((await dispatch('GET', '/api/agents/a1/profile')).data, { name: 'Ana' });
  assert.equal((await dispatch('POST', '/api/agents/a1/profile', { name: 'Bia' })).status, 200);
  assert.deepEqual((await dispatch('POST', '/api/agents', { name: 'Caio', cwd: '/x' })).data, { ok: true, id: 'a2' });
  assert.deepEqual(calls, [
    ['update', 'a1', { name: 'Bia' }],
    ['create', { name: 'Caio', cwd: '/x' }],
  ]);
  assert.equal((await dispatch('GET', '/api/agents/nope/profile')).status, 404);
  assert.equal((await dispatch('POST', '/api/form')).status, 405);
});

test('extensions: list, phone screen and calls', async () => {
  const { dispatch, calls } = setup();
  assert.deepEqual((await dispatch('GET', '/api/extensions')).data, { items: [{ id: 'tasks', phone: true }] });
  assert.equal((await dispatch('POST', '/api/extensions/ui', { id: 'tasks' })).data.files.js, '');
  assert.deepEqual((await dispatch('POST', '/api/extensions/ui', { id: 'tasks', have: 'h1' })).data, { hash: 'h1' });
  assert.equal((await dispatch('POST', '/api/extensions/ui', { id: 'nope' })).status, 400);
  assert.deepEqual((await dispatch('POST', '/api/extensions/call', { id: 'tasks', name: 'board', args: ['/p', 1] })).data, { value: 2 });
  await dispatch('POST', '/api/extensions/call', { id: 'tasks', name: 'x', args: 'not a list' });
  assert.deepEqual(calls, [
    ['extCall', 'tasks', 'board', ['/p', 1]],
    ['extCall', 'tasks', 'x', []],
  ]);
});

test('extension management routes pass the id and the switch', async () => {
  const { dispatch, calls } = setup();
  assert.equal((await dispatch('POST', '/api/extensions/enable', { id: 'tasks', on: 1 })).status, 200);
  assert.deepEqual(await dispatch('POST', '/api/extensions/enable', { id: 'remote', on: false }), { status: 400, data: { error: 'self' } });
  assert.equal((await dispatch('POST', '/api/extensions/uninstall', { id: 'notes' })).status, 200);
  assert.equal((await dispatch('POST', '/api/extensions/uninstall', {})).status, 404);
  assert.equal((await dispatch('POST', '/api/extensions/update', { id: 'mine' })).status, 200);
  assert.equal((await dispatch('POST', '/api/extensions/check', {})).status, 200);
  assert.equal((await dispatch('GET', '/api/extensions/check')).status, 405);
  assert.deepEqual(calls, [
    ['extEnable', 'tasks', true],
    ['extEnable', 'remote', false],
    ['extUninstall', 'notes'],
    ['extUninstall', ''],
    ['extUpdate', 'mine'],
    ['extCheck'],
  ]);
});
