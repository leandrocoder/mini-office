const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { prepareDataDir } = require('../src/data-dir');
const { openStore } = require('../src/store');

function userData(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mini-office-data-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const read = (file) => fs.readFileSync(file, 'utf8');

function oldLayout(dir) {
  write(path.join(dir, 'store/app.json'), JSON.stringify({ version: 1, me: { name: 'Ana' }, officeOrder: [], agentOrder: ['a'] }));
  write(path.join(dir, 'store/agents/a.json'), JSON.stringify({ id: 'a', name: 'A', cwd: '/w' }));
  write(path.join(dir, 'store/offices/x/office.json'), JSON.stringify({ cwd: '/w', notes: [{ id: 'n', text: 'hi' }] }));
  write(path.join(dir, 'settings.json'), '{"language":"en"}');
  write(path.join(dir, 'usage.json'), '{}');
  write(path.join(dir, 'remote.json'), '{"token":"t"}');
  write(path.join(dir, 'task-details/c1.md'), 'long text');
  write(path.join(dir, 'artifacts/a/page.html'), '<p>x</p>');
  write(path.join(dir, 'uploads/a/photo.jpg'), 'jpg');
  write(path.join(dir, 'worktrees/repo/a/file'), 'wt');
  write(path.join(dir, 'Cache/blob'), 'cache');
}

test('moves the old layout into data/ and the store reads it from there', (t) => {
  const dir = userData(t);
  oldLayout(dir);
  const data = prepareDataDir(dir);
  assert.equal(data, path.join(dir, 'data'));
  assert.equal(fs.existsSync(path.join(dir, 'store')), false);
  for (const name of ['settings.json', 'usage.json', 'remote.json', 'task-details', 'artifacts', 'uploads']) {
    assert.equal(fs.existsSync(path.join(dir, name)), false, name);
    assert.ok(fs.existsSync(path.join(data, name)), name);
  }
  assert.equal(read(path.join(data, 'artifacts/a/page.html')), '<p>x</p>');
  assert.equal(read(path.join(dir, 'worktrees/repo/a/file')), 'wt', 'old worktrees stay, git knows their path');
  assert.equal(read(path.join(dir, 'Cache/blob')), 'cache', 'Electron files stay');

  const store = openStore(data);
  assert.deepEqual(store.problems, []);
  assert.equal(store.data.me.name, 'Ana');
  assert.deepEqual(store.data.agents.map((a) => a.id), ['a']);
  assert.deepEqual(store.data.notes['/w'], [{ id: 'n', text: 'hi' }]);
  assert.equal(store.readDetails('c1'), 'long text');
});

test('running again does nothing and an interrupted move finishes without losing files', (t) => {
  const dir = userData(t);
  oldLayout(dir);
  const data = prepareDataDir(dir);
  assert.equal(prepareDataDir(dir), data);
  assert.equal(read(path.join(data, 'settings.json')), '{"language":"en"}');

  // Queda no meio: parte já em data/, parte ainda em store/.
  write(path.join(dir, 'store/agents/b.json'), JSON.stringify({ id: 'b', name: 'B', cwd: '/w' }));
  write(path.join(dir, 'settings.json'), '{"language":"es"}');
  prepareDataDir(dir);
  assert.ok(fs.existsSync(path.join(data, 'agents/a.json')));
  assert.ok(fs.existsSync(path.join(data, 'agents/b.json')));
  assert.equal(read(path.join(data, 'settings.json')), '{"language":"en"}', 'newer file in data/ wins');
  const kept = fs.readdirSync(data).filter((n) => n.startsWith('settings.json.old-'));
  assert.equal(kept.length, 1);
  assert.equal(read(path.join(data, kept[0])), '{"language":"es"}');
});

test('a fresh install starts with an empty data/ folder', (t) => {
  const dir = userData(t);
  const data = prepareDataDir(dir);
  assert.deepEqual(fs.readdirSync(dir), ['data']);
  const store = openStore(data);
  assert.deepEqual(store.data.agents, []);
});
