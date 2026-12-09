const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { openBoardStore, repairBoards } = require('../extensions/tasks/board-store');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mo-tasks-'));

test('saves one file per office and reads them back', () => {
  const dir = tmp();
  const store = openBoardStore(dir);
  store.save('/a', [{ id: '1', title: 'One', column: 'todo' }]);
  store.save('/b', [{ id: '2', title: 'Two', column: 'done' }]);
  assert.equal(fs.readdirSync(path.join(dir, 'boards')).length, 2);
  const boards = openBoardStore(dir).load();
  assert.deepEqual(Object.keys(boards).sort(), ['/a', '/b']);
  assert.equal(boards['/a'][0].title, 'One');
});

test('an empty board removes its file', () => {
  const dir = tmp();
  const store = openBoardStore(dir);
  store.save('/a', [{ id: '1', title: 'One', column: 'todo' }]);
  store.save('/a', []);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'boards')), []);
  assert.deepEqual(openBoardStore(dir).load(), {});
});

test('a broken file goes to corrupt/ and the others still load', () => {
  const dir = tmp();
  const store = openBoardStore(dir);
  store.save('/a', [{ id: '1', title: 'One', column: 'todo' }]);
  fs.writeFileSync(path.join(dir, 'boards', 'broken.json'), '{ nope');
  const fresh = openBoardStore(dir);
  const boards = fresh.load();
  assert.deepEqual(Object.keys(boards), ['/a']);
  assert.equal(fresh.problems.length, 1);
  assert.equal(fs.readdirSync(path.join(dir, 'corrupt')).length, 1);
});

test('details: write, read, and empty text removes them', () => {
  const store = openBoardStore(tmp());
  assert.equal(store.readDetails('x'), '');
  store.writeDetails('x', 'long text');
  assert.equal(store.readDetails('x'), 'long text');
  store.writeDetails('x', '');
  assert.equal(store.readDetails('x'), '');
});

test('repair: a card on two boards stays on the first, a gone agent sends it to To do', () => {
  const boards = {
    '/a': [{ id: '1', column: 'agent-1', startedAt: 'x' }, { id: '2', column: 'gone' }],
    '/b': [{ id: '1', column: 'todo' }],
  };
  const fixed = repairBoards(boards, (cwd, id) => cwd === '/a' && id === 'agent-1');
  assert.deepEqual(fixed['/a'].map((c) => c.column), ['agent-1', 'todo']);
  assert.equal(fixed['/b'], undefined);
});
