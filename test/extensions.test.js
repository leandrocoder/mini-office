const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createExtensionHost, readManifest, localized, createStorage } = require('../src/extensions');

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'mo-ext-test-'));
}

function writeExt(dir, manifest, files = {}) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'extension.json'), JSON.stringify(manifest));
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
}

// main.js that records what happens in a global, so the test can see it.
const MAIN = `
module.exports = {
  activate(ctx) {
    globalThis.extLog.push(['activate', ctx.id, ctx.t('hello', { name: 'Ana' })]);
    ctx.handle('add', (a, b) => a + b);
    ctx.handle('greet', () => ctx.greeting);
    ctx.on('ping', (x) => globalThis.extLog.push(['ping', ctx.id, x]));
    ctx.onDispose(() => globalThis.extLog.push(['dispose', ctx.id]));
    ctx.storage.set('count', (ctx.storage.get('count', 0)) + 1);
  },
};`;

function setup() {
  const root = tmp();
  const dirs = {
    bundledDir: path.join(root, 'bundled'),
    userDir: path.join(root, 'data', 'extensions'),
    stateFile: path.join(root, 'data', 'extensions.json'),
    storageDir: path.join(root, 'data', 'extension-data'),
  };
  globalThis.extLog = [];
  let changes = 0;
  let lang = 'pt-BR';
  const host = createExtensionHost({
    ...dirs,
    services: () => ({ greeting: 'oi' }),
    lang: () => lang,
    onChange: () => changes++,
  });
  return { root, dirs, host, changes: () => changes, setLang: (l) => (lang = l) };
}

test('readManifest checks the id and the listed files', () => {
  const dir = tmp();
  writeExt(dir, { id: 'Bad Id' });
  assert.deepEqual(readManifest(dir), { error: 'badId' });
  writeExt(dir, { id: 'good', main: 'main.js' });
  assert.equal(readManifest(dir).error, 'missingFile');
  writeExt(dir, { id: 'good', main: '../outside.js' });
  assert.equal(readManifest(dir).error, 'missingFile');
  writeExt(dir, { id: 'good', main: 'main.js', name: { en: 'Good', 'pt-BR': 'Boa' } }, { 'main.js': '' });
  assert.equal(readManifest(dir).manifest.main, 'main.js');
  assert.deepEqual(readManifest(path.join(dir, 'nope')), { error: 'noManifest' });
});

test('localized picks the language, then the base language, then English', () => {
  const v = { en: 'Hi', pt: 'Oi', es: 'Hola' };
  assert.equal(localized(v, 'es'), 'Hola');
  assert.equal(localized(v, 'pt-BR'), 'Oi');
  assert.equal(localized(v, 'fr'), 'Hi');
  assert.equal(localized('Plain', 'fr'), 'Plain');
});

test('storage keeps values between instances', () => {
  const file = path.join(tmp(), 'x', 'storage.json');
  const a = createStorage(file);
  a.set('list', [1, 2]);
  const got = a.get('list');
  got.push(3); // a copy: changing it does not change the store
  assert.deepEqual(createStorage(file).get('list'), [1, 2]);
  a.set('list', null);
  assert.equal(createStorage(file).get('list', 'none'), 'none');
});

test('start activates bundled and installed extensions, with ctx services and texts', async () => {
  const { dirs, host } = setup();
  writeExt(path.join(dirs.bundledDir, 'one'), { id: 'one', name: 'One', main: 'main.js', renderer: 'r.js' }, {
    'main.js': MAIN,
    'r.js': '',
    'locales/en.json': JSON.stringify({ hello: 'Hello {name}', only: 'en' }),
    'locales/pt-BR.json': JSON.stringify({ hello: 'Olá {name}' }),
  });
  writeExt(path.join(dirs.userDir, 'broken'), { id: 'broken', main: 'main.js' }, { 'main.js': 'throw new Error("boom")' });
  writeExt(path.join(dirs.userDir, 'nomanifest'), {}, {});
  fs.rmSync(path.join(dirs.userDir, 'nomanifest', 'extension.json'));
  await host.start();

  assert.deepEqual(globalThis.extLog, [['activate', 'one', 'Olá Ana']]);
  assert.equal(await host.invoke('one', 'add', [2, 3]), 5);
  assert.equal(await host.invoke('one', 'greet', []), 'oi');
  assert.deepEqual(host.strings('one'), { hello: 'Olá {name}', only: 'en' });
  host.emit('ping', 7);
  assert.deepEqual(globalThis.extLog.at(-1), ['ping', 'one', 7]);

  const list = host.list();
  const one = list.find((e) => e.id === 'one');
  assert.equal(one.active, true);
  assert.equal(one.builtIn, true);
  assert.equal(one.renderer, 'r.js');
  const broken = list.find((e) => e.id === 'broken');
  assert.equal(broken.active, false);
  assert.match(broken.error, /boom/);
  assert.ok(list.some((e) => !e.valid && e.error === 'noManifest'));

  assert.ok(host.fileFor('one', 'r.js').endsWith(path.join('one', 'r.js')));
  assert.equal(host.fileFor('one', '../../secret'), null);
  assert.equal(host.fileFor('broken', 'main.js'), null);
});

test('turning off disposes, survives a restart and turning on activates again', async () => {
  const { dirs, host } = setup();
  writeExt(path.join(dirs.bundledDir, 'one'), { id: 'one', main: 'main.js' }, { 'main.js': MAIN });
  await host.start();
  await host.setEnabled('one', false);
  assert.deepEqual(globalThis.extLog.at(-1), ['dispose', 'one']);
  await assert.rejects(host.invoke('one', 'add', [1, 1]));

  const again = createExtensionHost({ ...dirs });
  await again.start();
  assert.equal(again.list()[0].enabled, false);
  assert.equal(again.list()[0].active, false);

  await host.setEnabled('one', true);
  assert.equal(await host.invoke('one', 'add', [1, 1]), 2);
  assert.equal(createStorage(path.join(dirs.storageDir, 'one', 'storage.json')).get('count'), 2);
});

test('install copies the folder, overrides a bundled one and uninstall brings it back', async () => {
  const { dirs, host } = setup();
  writeExt(path.join(dirs.bundledDir, 'one'), { id: 'one', version: '1.0.0' }, {});
  await host.start();
  const src = path.join(tmp(), 'my-ext');
  writeExt(src, { id: 'one', version: '2.0.0', main: 'main.js' }, { 'main.js': MAIN, 'node_modules/x/index.js': '' });

  const res = await host.install(src);
  assert.deepEqual(res, { ok: true, id: 'one' });
  assert.ok(fs.existsSync(path.join(dirs.userDir, 'one', 'main.js')));
  assert.ok(!fs.existsSync(path.join(dirs.userDir, 'one', 'node_modules')));
  let one = host.list().find((e) => e.id === 'one');
  assert.equal(one.version, '2.0.0');
  assert.equal(one.overrides, true);
  assert.equal(one.builtIn, false);

  await host.uninstall('one');
  one = host.list().find((e) => e.id === 'one');
  assert.equal(one.version, '1.0.0');
  assert.equal(one.builtIn, true);
  assert.deepEqual(await host.uninstall('one'), { error: 'builtIn' });
  assert.equal((await host.install(path.join(tmp(), 'empty'))).error, 'noManifest');
});

test('reload picks up edits to the extension files', async () => {
  const { dirs, host } = setup();
  const dir = path.join(dirs.userDir, 'live');
  writeExt(dir, { id: 'live', main: 'main.js' }, { 'main.js': 'module.exports = { activate(ctx) { ctx.handle("v", () => 1); } };' });
  await host.start();
  assert.equal(await host.invoke('live', 'v', []), 1);
  fs.writeFileSync(path.join(dir, 'main.js'), 'module.exports = { activate(ctx) { ctx.handle("v", () => 2); } };');
  await host.reload('live');
  assert.equal(await host.invoke('live', 'v', []), 2);
});

test('places can be hidden per extension and the choice is kept', async () => {
  const { dirs, host } = setup();
  writeExt(path.join(dirs.bundledDir, 'one'), { id: 'one' }, {});
  await host.start();
  assert.deepEqual(host.list()[0].options, {});
  assert.deepEqual(host.setOption('one', 'agentBar', false), { ok: true });
  assert.deepEqual(host.list()[0].options, { agentBar: false });
  assert.equal(host.setOption('one', 'bad place!', false).error, 'notFound');
  assert.equal(host.setOption('ghost', 'agentBar', false).error, 'notFound');

  const again = createExtensionHost({ ...dirs });
  await again.start();
  assert.deepEqual(again.list()[0].options, { agentBar: false });
  host.setOption('one', 'agentBar', true);
  assert.deepEqual(host.list()[0].options, {});
});

test('the bar of the icons comes from the manifest and the user can change it', async () => {
  const { dirs, host } = setup();
  writeExt(path.join(dirs.bundledDir, 'left'), { id: 'left' }, {});
  writeExt(path.join(dirs.bundledDir, 'top'), { id: 'top', bar: 'top' }, {});
  writeExt(path.join(dirs.bundledDir, 'bad'), { id: 'bad', bar: 'bottom' }, {});
  await host.start();
  const byId = () => Object.fromEntries(host.list().map((e) => [e.id, e]));
  assert.equal(byId().left.bar, 'activity');
  assert.equal(byId().top.bar, 'top');
  assert.equal(byId().top.defaultBar, 'top');
  assert.equal(byId().bad, undefined); // a bad bar makes the manifest invalid

  assert.deepEqual(host.setBar('left', 'top'), { ok: true });
  assert.equal(byId().left.bar, 'top');
  assert.deepEqual(byId().left.options, { bar: 'top' });
  assert.equal(host.setBar('left', 'bottom').error, 'notFound');
  assert.equal(host.setBar('ghost', 'top').error, 'notFound');

  const again = createExtensionHost({ ...dirs });
  await again.start();
  assert.equal(again.list().find((e) => e.id === 'left').bar, 'top');

  // Back to the manifest's bar: nothing is kept.
  host.setBar('left', 'activity');
  assert.deepEqual(byId().left.options, {});
  host.setBar('top', 'activity');
  assert.equal(byId().top.bar, 'activity');
  assert.deepEqual(byId().top.options, { bar: 'activity' });
});

test('an extension can be available only in some projects', async () => {
  const { dirs, host } = setup();
  writeExt(path.join(dirs.bundledDir, 'one'), { id: 'one' }, {});
  await host.start();
  const a = path.resolve('/work/a');
  const b = path.resolve('/work/b');
  assert.equal(host.list()[0].projects, null);
  assert.equal(host.availableIn('one', a), true);

  assert.deepEqual(host.setProjects('one', [a, a]), { ok: true });
  assert.deepEqual(host.list()[0].projects, [a]);
  assert.equal(host.availableIn('one', a), true);
  assert.equal(host.availableIn('one', b), false);
  assert.equal(host.setProjects('one', ['relative']).error, 'badProjects');
  assert.equal(host.setProjects('one', 'x').error, 'badProjects');
  assert.equal(host.setProjects('ghost', [a]).error, 'notFound');

  // The folder moved, and the choice is kept when the app opens again.
  host.relinkProject(a, b);
  const again = createExtensionHost({ ...dirs });
  await again.start();
  assert.deepEqual(again.list()[0].projects, [b]);

  again.setProjects('one', []); // no project at all
  assert.equal(again.availableIn('one', b), false);
  again.setProjects('one', null);
  assert.equal(again.availableIn('one', a), true);
  assert.deepEqual(again.list()[0].options, {});
});

test('icon is a short text or an image file inside the folder', () => {
  const dir = tmp();
  writeExt(dir, { id: 'a', icon: '⚡' });
  assert.equal(readManifest(dir).manifest.icon, '⚡');
  writeExt(dir, { id: 'a', icon: 'icon.svg' }, { 'icon.svg': '<svg/>' });
  assert.equal(readManifest(dir).manifest.iconFile, 'icon.svg');
  writeExt(dir, { id: 'a', icon: '../x.svg' });
  assert.equal(readManifest(dir).error, 'missingFile');
});

test('a turned-off extension only serves its icon, and readme reads README.md', async () => {
  const { dirs, host } = setup();
  writeExt(path.join(dirs.bundledDir, 'one'), { id: 'one', icon: 'i.svg', renderer: 'r.js' }, { 'i.svg': '<svg/>', 'r.js': '', 'README.md': '# One' });
  await host.start();
  await host.setEnabled('one', false);
  assert.ok(host.fileFor('one', 'i.svg'));
  assert.equal(host.fileFor('one', 'r.js'), null);
  assert.equal(host.readme('one'), '# One');
  assert.equal(host.readme('ghost'), '');
});

test('extensions call what others expose, only while the other one runs', async () => {
  const { dirs, host } = setup();
  writeExt(path.join(dirs.userDir, 'board'), { id: 'board', main: 'main.js' }, {
    'main.js': `module.exports = { activate(ctx) { ctx.expose('cards', (cwd) => ['card of ' + cwd]); } };`,
  });
  writeExt(path.join(dirs.userDir, 'boss'), { id: 'boss', main: 'main.js' }, {
    'main.js': `module.exports = { activate(ctx) {
      ctx.handle('read', () => ctx.extensions.call('board', 'cards', '/w'));
      ctx.handle('has', () => [ctx.extensions.has('board'), ctx.extensions.has('board', 'cards'), ctx.extensions.has('board', 'nope'), ctx.extensions.has('ghost')]);
    } };`,
  });
  await host.start();
  assert.deepEqual(await host.invoke('boss', 'read', []), ['card of /w']);
  assert.deepEqual(await host.invoke('boss', 'has', []), [true, true, false, false]);
  assert.deepEqual(await host.callExposed('board', 'cards', ['/x']), ['card of /x']);

  await host.setEnabled('board', false);
  await assert.rejects(host.invoke('boss', 'read', []), (err) => err.code === 'unavailable');
  await assert.rejects(host.callExposed('board', 'nope', []), (err) => err.code === 'unavailable');
});

test('prepare runs before main.js; its error keeps the extension off with a readable text', async () => {
  const { dirs } = setup();
  writeExt(path.join(dirs.userDir, 'deps'), { id: 'deps', main: 'main.js' }, {
    'main.js': `module.exports = { activate() { globalThis.extLog.push(['started']); } };`,
  });
  const seen = [];
  let fail = true;
  const host = createExtensionHost({
    ...dirs,
    prepare: async (dir) => {
      seen.push(path.basename(dir));
      return fail ? { error: 'npmFailed', detail: 'E404 left-pad' } : null;
    },
  });
  await host.start();
  const ext = host.list().find((e) => e.id === 'deps');
  assert.equal(ext.active, false);
  assert.match(ext.error, /^npm install failed:\nE404 left-pad$/);
  assert.deepEqual(globalThis.extLog, []);
  fail = false;
  await host.reload('deps');
  assert.equal(host.list().find((e) => e.id === 'deps').active, true);
  assert.deepEqual(globalThis.extLog, [['started']]);
  assert.deepEqual(seen, ['deps', 'deps']);
});

test('phoneFiles sends phone.js, phone.css and the texts of an active extension', async () => {
  const { dirs, host } = setup();
  writeExt(path.join(dirs.bundledDir, 'one'), { id: 'one', phone: 'p.js', phoneStyle: 'p.css' }, { 'p.js': 'js', 'p.css': 'css', 'locales/en.json': '{"title":"One"}' });
  writeExt(path.join(dirs.bundledDir, 'two'), { id: 'two' });
  writeExt(path.join(dirs.bundledDir, 'bad'), { id: 'bad', phone: 'missing.js' });
  await host.start();
  assert.deepEqual(host.phoneFiles('one'), { js: 'js', css: 'css', strings: { title: 'One' } });
  assert.equal(host.list().find((e) => e.id === 'one').phone, 'p.js');
  assert.equal(host.phoneFiles('two'), null);
  assert.equal(readManifest(path.join(dirs.bundledDir, 'bad')).error, 'missingFile');
  await host.setEnabled('one', false);
  assert.equal(host.phoneFiles('one'), null);
});
