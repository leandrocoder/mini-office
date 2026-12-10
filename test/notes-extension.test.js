const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const notes = require('../extensions/notes/main');

// A ctx with just what the Notes extension uses.
function fakeCtx(dir, { legacy } = {}) {
  const store = {};
  const handlers = new Map();
  const tools = new Map();
  const remote = new Map();
  const agents = [
    { id: 'a1', name: 'Ana', cwd: '/w' },
    { id: 'b1', name: 'Bia', cwd: '/w' },
    { id: 'c1', name: 'Caio', cwd: '/other' },
  ];
  const ctx = {
    id: 'notes',
    dataDir: dir,
    storage: { get: (k) => store[k], set: (k, v) => (store[k] = v) },
    handle: (name, fn) => handlers.set(name, fn),
    on: () => {},
    send: () => {},
    me: () => ({ name: 'Leo' }),
    agents: { get: (id) => agents.find((a) => a.id === id) || null, list: (cwd) => agents.filter((a) => !cwd || a.cwd === cwd) },
    offices: { list: () => [{ cwd: '/w' }, { cwd: '/other' }], get: (cwd) => ({ cwd, name: path.basename(cwd) }) },
    mcp: { tool: (def) => tools.set(def.name, def) },
    remote: { handle: (name, fn) => remote.set(name, fn), broadcast: () => {} },
    legacy,
  };
  notes.activate(ctx);
  const call = (name, caller, args) => tools.get(name).run(caller, args);
  return { ctx, handlers, call, remote, agents };
}

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mo-notes-'));

test('an agent creates a note and reads it back', () => {
  const { call, agents } = fakeCtx(tmp());
  const out = call('edit_notes', agents[0], { text: '# Plan\nstep 1' });
  assert.match(out, /Created note/);
  assert.match(call('read_notes', agents[0], {}), /# Plan/);
});

test('access self: only the notes the agent wrote', () => {
  const { handlers, call, agents } = fakeCtx(tmp());
  handlers.get('setAccess')('self');
  call('edit_notes', agents[0], { text: 'by Ana' });
  call('edit_notes', agents[1], { text: 'by Bia' });
  const read = call('read_notes', agents[0], {});
  assert.match(read, /by Ana/);
  assert.doesNotMatch(read, /by Bia/);
});

test('another office needs access all', () => {
  const { handlers, call, agents } = fakeCtx(tmp());
  assert.throws(() => call('read_notes', agents[0], { folder: '/other' }), /not allowed/);
  handlers.get('setAccess')('all');
  assert.match(call('read_notes', agents[0], { folder: '/other' }), /no notes/);
});

test('append, replace with empty text deletes', () => {
  const { call, agents, handlers } = fakeCtx(tmp());
  const id = call('edit_notes', agents[0], { text: 'one' }).match(/note (\w+)/)[1];
  call('edit_notes', agents[0], { note_id: id, text: 'two', mode: 'append' });
  assert.equal(handlers.get('state')().notes['/w'][0].text, 'one\n\ntwo');
  assert.match(call('edit_notes', agents[0], { note_id: id, text: '' }), /Deleted/);
  assert.equal(handlers.get('state')().notes['/w'], undefined);
});

test('notes survive a restart and the legacy ones are moved once', () => {
  const dir = tmp();
  let finished = 0;
  const legacy = {
    notes: () => ({ '/w': [{ id: 'old', author: 'me', authorName: 'Leo', text: 'from the app', createdAt: 'x', updatedAt: 'x' }] }),
    access: () => 'all',
    finish: () => finished++,
  };
  const first = fakeCtx(dir, { legacy });
  assert.equal(finished, 1);
  assert.equal(first.handlers.get('state')().access, 'all');
  first.handlers.get('create')('/w', 'new one');
  const again = fakeCtx(dir); // a new storage: the files on disk are what counts
  const texts = again.handlers.get('state')().notes['/w'].map((n) => n.text).sort();
  assert.deepEqual(texts, ['from the app', 'new one']);
});

test('phone: a new note in a known office, null for an unknown one', () => {
  const { remote, handlers } = fakeCtx(tmp());
  assert.equal(remote.get('notes')('/nowhere', false), null);
  const { id } = remote.get('setNote')('/w', '', 'from the phone', true);
  assert.equal(handlers.get('state')().notes['/w'][0].id, id);
});
