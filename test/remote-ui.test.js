const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createRemoteUi, MIN_LOADER } = require('../src/remote-ui');

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-ui-'));
  fs.writeFileSync(path.join(dir, 'index.html'), '<main id="view"></main>');
  fs.writeFileSync(path.join(dir, 'styles.css'), 'main{}');
  fs.writeFileSync(path.join(dir, 'app.js'), 'var app = 1;');
  const avatar = path.join(dir, 'avatar.js');
  fs.writeFileSync(avatar, 'var avatar = 1;');
  return { dir, avatar };
}

test('sends the files when the phone has no copy or an old one', () => {
  const ui = createRemoteUi(fixture());
  const first = ui.get({ have: '', loader: MIN_LOADER });
  assert.match(first.hash, /^[0-9a-f]{24}$/);
  assert.deepStrictEqual(first.files, { html: '<main id="view"></main>', css: 'main{}', js: ['var avatar = 1;', 'var app = 1;'] });
  assert.strictEqual(first.build, null);
  assert.ok(ui.get({ have: 'old', loader: MIN_LOADER }).files);
});

test('sends only the hash when the phone already has this version', () => {
  const ui = createRemoteUi(fixture());
  const { hash } = ui.get({ loader: MIN_LOADER });
  assert.deepStrictEqual(ui.get({ have: hash, loader: MIN_LOADER }), { hash, build: null });
});

test('changes the hash when a file or the build changes', async () => {
  const f = fixture();
  const ui = createRemoteUi(f);
  const before = ui.get({ loader: MIN_LOADER }).hash;
  await new Promise((r) => setTimeout(r, 20)); // mtime diferente
  fs.writeFileSync(path.join(f.dir, 'app.js'), 'var app = 2;');
  const after = ui.get({ loader: MIN_LOADER });
  assert.notStrictEqual(after.hash, before);
  assert.deepStrictEqual(after.files.js, ['var avatar = 1;', 'var app = 2;']);
  fs.writeFileSync(path.join(f.dir, 'build.json'), JSON.stringify({ at: '2026-11-12T17:00:00.000Z', commit: 'abc1234' }));
  const built = ui.get({ loader: MIN_LOADER });
  assert.notStrictEqual(built.hash, after.hash);
  assert.deepStrictEqual(built.build, { at: '2026-11-12T17:00:00.000Z', commit: 'abc1234' });
});

test('refuses a loader older than the UI needs', () => {
  const ui = createRemoteUi(fixture());
  assert.deepStrictEqual(ui.get({ have: '', loader: 0 }), { error: 'loaderOld' });
  assert.deepStrictEqual(ui.get({ have: '' }), { error: 'loaderOld' });
});

test('serves the real phone UI files from the repo', () => {
  const avatar = path.join(__dirname, '..', 'src', 'renderer', 'vendor', 'habblaud-avatar.js');
  if (!fs.existsSync(avatar)) return; // o avatar é gerado por npm run build:avatar
  const res = createRemoteUi().get({ loader: MIN_LOADER });
  assert.match(res.files.html, /id="view"/);
  assert.match(res.files.js[1], /MoLoader\.onReady/);
});
