const test = require('node:test');
const assert = require('node:assert/strict');
const { placeOf, savedWindows, isTerminalReply, createRestore } = require('../src/windows');
const screens = require('../src/screens');

const displays = [{ workArea: { x: 0, y: 25, width: 1440, height: 875 } }];

test('a window opens where it was only while that place is on a screen', () => {
  const bounds = { x: 100, y: 100, width: 1300, height: 820 };
  assert.deepEqual(placeOf(bounds, displays), bounds);
  assert.equal(placeOf({ ...bounds, x: 3000 }, displays), null); // the second screen is gone
  assert.equal(placeOf({ ...bounds, y: -500 }, displays), null); // top bar out of reach
  assert.equal(placeOf(null, displays), null);
  assert.equal(placeOf({ x: 1 }, displays), null);
});

test('saved windows keep only their own interface state', () => {
  assert.deepEqual(savedWindows([{ bounds: null, ui: { 'current-office': '/a', clock: {} } }, null, 'x']), [
    { bounds: null, maximized: false, ui: { 'current-office': '/a' } },
  ]);
  assert.deepEqual(savedWindows(undefined), []);
});

test('tells what a terminal answers from what you type', () => {
  for (const reply of ['\x1b[?1;2c', '\x1b[>0;276;0c', '\x1b[12;40R', '\x1b[0n', '\x1b[?2026;2$y', '\x1bP>|xterm.js(6)\x1b\\', '\x1b]11;rgb:1a/1b/1e\x07']) {
    assert.ok(isTerminalReply(reply), JSON.stringify(reply));
  }
  for (const typed of ['a', '\r', '\x1b', '\x1b\r', '\x1b[A', '\x1b[1;5C', '\x1b[Z', '\x1b[200~text\x1b[201~', '\x1b[I', '\x03']) {
    assert.ok(!isTerminalReply(typed), JSON.stringify(typed));
  }
});

test('each open conversation comes back in one window only', () => {
  const officeOf = (id) => ({ a: '/x', b: '/x', c: '/y' })[id];
  const all = createRestore(['a', 'b', 'c']);
  assert.deepEqual(all.claim({ mode: 'all', officeOf }), ['a', 'b', 'c']);
  assert.deepEqual(all.claim({ mode: 'all', officeOf }), []);
  const office = createRestore(['a', 'b', 'c']);
  assert.deepEqual(office.claim({ mode: 'office', office: '/y', officeOf }), ['c']);
  assert.deepEqual(office.claim({ mode: 'office', office: '/x', officeOf }), ['a', 'b']);
  const active = createRestore(['a', 'b']);
  assert.deepEqual(active.claim({ mode: 'active', active: 'b', officeOf }), ['b']);
  assert.deepEqual(createRestore(null).claim({ mode: 'all', officeOf }), []);
});

test('a snapshot has the output up to its version, the rest comes after', async () => {
  screens.open('s', 20, 5);
  screens.write('s', '\x1b[?2004h\x1b[31mred\x1b[0m');
  const wait = screens.snapshot('s');
  screens.write('s', 'LATER');
  const snap = await wait;
  assert.equal(snap.version, 1);
  assert.match(snap.data, /red/);
  assert.match(snap.data, /\x1b\[\?2004h/); // the modes come too
  assert.doesNotMatch(snap.data, /LATER/);
  assert.deepEqual([snap.cols, snap.rows], [20, 5]);
  assert.equal(screens.version('s'), 2);
  screens.close('s');
  assert.equal(await screens.snapshot('s'), null);
});
