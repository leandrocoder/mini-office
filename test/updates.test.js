const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createUpdateChecker, isNewer, cleanRemote, changesUrl, REPO_URL } = require('../src/updates');

const remote = (patch = {}) => cleanRemote({ at: '2026-12-02T10:00:00Z', commit: 'bbbbbbb', title: 'New thing', branch: '', pr: null, ...patch });

test('a newer commit on main is an update', () => {
  assert.strictEqual(isNewer({ commit: 'aaaaaaa', committedAt: '2026-12-01T10:00:00Z' }, remote()), true);
});

test('the same commit is not an update, even from a build with local changes', () => {
  assert.strictEqual(isNewer({ commit: 'bbbbbbb', committedAt: '2026-12-02T10:00:00Z' }, remote()), false);
  assert.strictEqual(isNewer({ commit: 'bbbbbbb+', committedAt: '2026-12-01T10:00:00Z' }, remote()), false);
});

test('a build newer than main (local commits) is not an update', () => {
  assert.strictEqual(isNewer({ commit: 'ccccccc', committedAt: '2026-12-03T10:00:00Z' }, remote()), false);
});

test('an old build.json without committedAt uses the build time', () => {
  assert.strictEqual(isNewer({ commit: 'aaaaaaa', at: '2026-12-01T12:00:00Z' }, remote()), true);
  assert.strictEqual(isNewer({ commit: 'aaaaaaa', at: '2026-12-02T12:00:00Z' }, remote()), false);
});

test('without local or remote info there is no update', () => {
  assert.strictEqual(isNewer(null, remote()), false);
  assert.strictEqual(isNewer({ commit: 'aaaaaaa', committedAt: '2026-12-01T10:00:00Z' }, null), false);
  assert.strictEqual(isNewer({ commit: '', committedAt: '' }, remote()), false);
});

test('cleanRemote rejects a broken version.json and cleans the fields', () => {
  assert.strictEqual(cleanRemote(null), null);
  assert.strictEqual(cleanRemote({ commit: 'abc' }), null);
  assert.strictEqual(cleanRemote({ at: 'not a date' }), null);
  const r = cleanRemote({ at: '2026-12-02T07:00:00-03:00', commit: 'ab<c>1', pr: -1, title: 5 });
  assert.deepStrictEqual(r, { at: '2026-12-02T10:00:00.000Z', commit: 'abc1', title: '', branch: '', pr: null });
});

test('changesUrl compares this build with main', () => {
  assert.strictEqual(changesUrl({ commit: 'aaaaaaa+' }, remote()), `${REPO_URL}/compare/aaaaaaa...bbbbbbb`);
  assert.strictEqual(changesUrl({ commit: '' }, remote()), `${REPO_URL}/commits/main`);
});

function appDir(build) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'updates-'));
  fs.mkdirSync(path.join(dir, 'src', 'remote', 'ui'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src', 'remote', 'ui', 'build.json'), JSON.stringify(build));
  return dir;
}

const respond = (body, ok = true) => async () => ({ ok, status: ok ? 200 : 404, json: async () => body });

test('check() reads build.json, fetches version.json and reports an update', async () => {
  const changes = [];
  const checker = createUpdateChecker({
    appDir: appDir({ commit: 'aaaaaaa', committedAt: '2026-12-01T10:00:00Z', at: '2026-12-01T11:00:00Z' }),
    fetchFn: respond({ at: '2026-12-02T10:00:00Z', commit: 'bbbbbbb', title: 'New thing', branch: 'feature', pr: 7 }),
    onChange: (s) => changes.push(s),
  });
  const state = await checker.check();
  assert.strictEqual(state.available, true);
  assert.strictEqual(state.error, false);
  assert.strictEqual(state.remote.pr, 7);
  assert.strictEqual(state.url, `${REPO_URL}/compare/aaaaaaa...bbbbbbb`);
  assert.strictEqual(changes[0].checking, true);
  assert.strictEqual(changes.at(-1).checking, false);
});

test('check() marks an error when the page does not answer', async () => {
  const checker = createUpdateChecker({
    appDir: appDir({ commit: 'aaaaaaa', committedAt: '2026-12-01T10:00:00Z' }),
    fetchFn: respond(null, false),
  });
  const state = await checker.check();
  assert.strictEqual(state.error, true);
  assert.strictEqual(state.available, false);
});

test('turning the check off hides the update', async () => {
  const checker = createUpdateChecker({
    appDir: appDir({ commit: 'aaaaaaa', committedAt: '2026-12-01T10:00:00Z' }),
    fetchFn: respond({ at: '2026-12-02T10:00:00Z', commit: 'bbbbbbb' }),
  });
  await checker.check();
  checker.setEnabled(false);
  assert.strictEqual(checker.get().available, false);
  assert.strictEqual(checker.get().enabled, false);
  checker.stop();
});
