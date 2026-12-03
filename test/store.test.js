const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { openStore } = require('../src/store');

const CWD = '/work/alpha';
const OTHER = '/work/beta';

// A pasta de dados (data/), dentro de uma temporária para o data.migrating ficar junto.
function userData(t) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'mini-office-store-'));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const dir = path.join(parent, 'data');
  fs.mkdirSync(dir);
  return dir;
}

const sample = () => ({
  agents: [
    { id: 'b', name: 'Second in list', cwd: CWD, createdAt: '2026-01-01', tasks: [{ text: 'x' }] },
    { id: 'a', name: 'First created', cwd: OTHER, createdAt: '2025-01-01', notes: 'mine' },
  ],
  offices: { [CWD]: { name: 'Alpha', description: 'desc', collapsed: true } },
  officeOrder: [OTHER, CWD],
  boards: {
    [CWD]: [
      { id: 'c1', title: 'one', column: 'todo', createdAt: '2026-01-01' },
      { id: 'c2', title: 'two', column: 'b', createdAt: '2026-01-02', startedAt: '2026-01-03' },
    ],
  },
  me: { name: 'Leandro', appearance: { hair: 1 } },
  notes: { [OTHER]: 'project notes' },
});

const writeLegacy = (dir, data) => fs.writeFileSync(path.join(dir, 'agents.json'), JSON.stringify(data));
const allFiles = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile());

test('migrates agents.json with every field and keeps the original as backup', (t) => {
  const dir = userData(t);
  writeLegacy(dir, sample());
  const store = openStore(dir);
  assert.deepEqual(store.data, sample());
  assert.deepEqual(store.problems, []);
  assert.equal(fs.existsSync(path.join(dir, 'agents.json')), false);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'agents.json.v1.bak'), 'utf8')), sample());
  assert.equal(fs.existsSync(`${dir}.migrating`), false);
  assert.deepEqual(openStore(dir).data, sample());
});

test('saving only writes the files that changed', (t) => {
  const dir = userData(t);
  writeLegacy(dir, sample());
  const store = openStore(dir);
  const agentFile = path.join(store.root, 'agents/a.json');
  const before = fs.statSync(agentFile).mtimeMs;
  fs.utimesSync(agentFile, new Date(1000), new Date(1000));
  const data = store.data;
  data.agents[0].name = 'Renamed';
  store.save(data);
  assert.equal(fs.statSync(agentFile).mtimeMs, 1000, 'other agent was rewritten');
  assert.ok(before > 1000);
  assert.equal(JSON.parse(fs.readFileSync(path.join(store.root, 'agents/b.json'), 'utf8')).name, 'Renamed');
});

test('a corrupt agent is quarantined and the rest still loads', (t) => {
  const dir = userData(t);
  writeLegacy(dir, sample());
  const { root } = openStore(dir);
  fs.writeFileSync(path.join(root, 'agents/a.json'), '{ broken');
  const store = openStore(dir);
  assert.deepEqual(store.data.agents.map((a) => a.id), ['b']);
  assert.equal(store.data.me.name, 'Leandro');
  assert.equal(store.data.boards[CWD].length, 2);
  assert.equal(store.problems.length, 1);
  assert.equal(store.problems[0].file, 'agents/a.json');
  const kept = fs.readdirSync(path.join(root, 'corrupt'));
  assert.equal(kept.length, 1);
  assert.equal(fs.readFileSync(path.join(root, 'corrupt', kept[0]), 'utf8'), '{ broken');
});

test('a corrupt board does not get overwritten or affect other offices', (t) => {
  const dir = userData(t);
  writeLegacy(dir, sample());
  const { root } = openStore(dir);
  const boardDir = fs.readdirSync(path.join(root, 'offices')).find((n) => fs.existsSync(path.join(root, 'offices', n, 'board.json')));
  fs.writeFileSync(path.join(root, 'offices', boardDir, 'board.json'), '[]');
  const store = openStore(dir);
  assert.equal(store.data.boards[CWD], undefined);
  assert.equal(store.data.offices[CWD].name, 'Alpha');
  store.save(store.data);
  assert.equal(fs.readdirSync(path.join(root, 'corrupt')).length, 1);
});

test('corrupt app.json keeps agents and falls back to creation order', (t) => {
  const dir = userData(t);
  writeLegacy(dir, sample());
  const { root } = openStore(dir);
  fs.writeFileSync(path.join(root, 'app.json'), 'nope');
  const store = openStore(dir);
  assert.deepEqual(store.data.agents.map((a) => a.id), ['a', 'b']);
  assert.deepEqual(store.data.me, {});
  assert.equal(store.problems[0].file, 'app.json');
});

test('an unreadable agents.json is kept, reported and never overwritten', (t) => {
  const dir = userData(t);
  fs.writeFileSync(path.join(dir, 'agents.json'), '{ half a file');
  const store = openStore(dir);
  assert.equal(store.problems[0].file, 'agents.json');
  assert.deepEqual(store.data.agents, []);
  store.save(store.data);
  assert.equal(fs.readFileSync(path.join(dir, 'agents.json.corrupt'), 'utf8'), '{ half a file');
});

test('a failed migration keeps using agents.json and retries on the next open', (t) => {
  const dir = userData(t);
  const bad = sample();
  bad.agents.push({ name: 'no id or cwd' });
  writeLegacy(dir, bad);
  t.mock.method(console, 'error', () => {});
  const store = openStore(dir);
  assert.equal(fs.existsSync(path.join(store.root, 'app.json')), false);
  assert.equal(store.data.agents.length, 3);
  store.data.me.name = 'Changed';
  store.save(store.data);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'agents.json'), 'utf8')).me.name, 'Changed');
  const fixed = sample();
  writeLegacy(dir, fixed);
  assert.deepEqual(openStore(dir).data, fixed);
  assert.equal(fs.existsSync(path.join(dir, 'agents.json')), false);
});

test('a crash during migration leaves agents.json as the source of data', (t) => {
  const dir = userData(t);
  writeLegacy(dir, sample());
  fs.mkdirSync(`${dir}.migrating/agents`, { recursive: true });
  fs.writeFileSync(`${dir}.migrating/agents/old.json`, '{}');
  assert.deepEqual(openStore(dir).data, sample());
});

test('a crash right after activating the store does not lose the old backup', (t) => {
  const dir = userData(t);
  writeLegacy(dir, sample());
  openStore(dir);
  fs.writeFileSync(path.join(dir, 'agents.json'), '"stale"');
  const store = openStore(dir);
  assert.deepEqual(store.data, sample());
  assert.equal(fs.existsSync(path.join(dir, 'agents.json')), false);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'agents.json.v1.bak'), 'utf8')), sample());
  assert.equal(fs.readdirSync(dir).filter((n) => n.startsWith('agents.json.v1.bak-')).length, 1);
});

test('removing data removes its files and renaming a folder moves its board', (t) => {
  const dir = userData(t);
  writeLegacy(dir, sample());
  const store = openStore(dir);
  const data = store.data;
  data.agents = data.agents.filter((a) => a.id !== 'a');
  data.boards[OTHER] = data.boards[CWD];
  delete data.boards[CWD];
  delete data.notes[OTHER];
  for (const card of data.boards[OTHER]) card.column = 'todo';
  store.save(data);
  assert.equal(fs.existsSync(path.join(store.root, 'agents/a.json')), false);
  const again = openStore(dir);
  assert.deepEqual(again.problems, []);
  assert.equal(again.data.boards[CWD], undefined);
  assert.equal(again.data.boards[OTHER].length, 2);
  assert.deepEqual(again.data.notes, {});
});

test('repairs cards duplicated or pointing at a missing agent after a crash', (t) => {
  const dir = userData(t);
  const data = sample();
  data.boards[CWD][1].column = 'gone';
  data.boards[OTHER] = [{ id: 'c1', title: 'one', column: 'todo' }];
  writeLegacy(dir, data);
  const store = openStore(dir);
  const all = Object.values(store.data.boards).flat();
  assert.deepEqual(all.map((c) => c.id).sort(), ['c1', 'c2']);
  const moved = all.find((c) => c.id === 'c2');
  assert.equal(moved.column, 'todo');
  assert.equal(moved.startedAt, undefined);
});

test('details live in their own file and survive long unicode text', (t) => {
  const dir = userData(t);
  writeLegacy(dir, sample());
  const store = openStore(dir);
  const text = `Descrição ção 🙂\n\n${'x'.repeat(200000)}`;
  assert.equal(store.readDetails('c1'), '');
  store.writeDetails('c1', text);
  assert.equal(openStore(dir).readDetails('c1'), text);
  assert.ok(!fs.readFileSync(path.join(store.root, 'app.json'), 'utf8').includes('xxxx'));
  store.writeDetails('c1', '');
  assert.equal(store.readDetails('c1'), '');
  assert.equal(allFiles(path.join(dir, 'task-details')).length, 0);
});

test('ids cannot escape the details folder', (t) => {
  const dir = userData(t);
  const store = openStore(dir);
  store.writeDetails('../../evil', 'text');
  assert.equal(fs.existsSync(path.join(dir, '..', 'evil.md')), false);
  assert.equal(allFiles(path.join(dir, 'task-details')).length, 1);
});

test('a first run without any data starts empty and saves', (t) => {
  const dir = userData(t);
  const store = openStore(dir);
  assert.deepEqual(store.problems, []);
  store.data.me.name = 'New';
  store.save(store.data);
  assert.equal(openStore(dir).data.me.name, 'New');
});

test('a stray file in the offices folder (like .DS_Store) is not read as an office', (t) => {
  const dir = userData(t);
  writeLegacy(dir, sample());
  openStore(dir);
  fs.writeFileSync(path.join(dir, 'offices', '.DS_Store'), 'binary');
  const store = openStore(dir);
  assert.deepEqual(store.problems, []);
  assert.ok(Object.keys(store.data.offices).length > 0);
});
