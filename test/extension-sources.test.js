const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { createExtensionHost } = require('../src/extensions');
const { createExtensionSources, parseRepo, findExtensions } = require('../src/extension-sources');

const gitEnv = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
const git = (cwd, ...args) => execFileSync('git', args, { cwd, env: gitEnv, stdio: 'pipe' }).toString().trim();

function writeExt(dir, id, version = '1.0.0', extra = '') {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'extension.json'), JSON.stringify({ id, name: id.toUpperCase(), version }));
  fs.writeFileSync(path.join(dir, 'README.md'), `# ${id}\n${extra}`);
}

// A git repo with the files made by fill(dir).
function makeRepo(root, name, fill) {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  fill(dir);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'init');
  return dir;
}

function commit(dir, fill) {
  fill(dir);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'change');
}

function setup(officialRepo) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mo-src-'));
  const data = path.join(root, 'data');
  const host = createExtensionHost({
    userDir: path.join(data, 'extensions'),
    stateFile: path.join(data, 'extensions.json'),
    storageDir: path.join(data, 'extension-data'),
  });
  const make = () =>
    createExtensionSources({
      host,
      cacheDir: path.join(data, 'extension-repos'),
      stateFile: path.join(data, 'extension-sources.json'),
      officialRepo,
    });
  return { root, data, host, sources: make(), make };
}

test('parseRepo understands GitHub names, URLs, local folders and #ref', () => {
  assert.deepEqual(parseRepo('someone/cool-ext'), { url: 'https://github.com/someone/cool-ext.git', ref: '' });
  assert.deepEqual(parseRepo('someone/cool-ext#v2'), { url: 'https://github.com/someone/cool-ext.git', ref: 'v2' });
  assert.deepEqual(parseRepo('github.com/a/b'), { url: 'https://github.com/a/b', ref: '' });
  assert.deepEqual(parseRepo('https://gitlab.com/a/b.git/'), { url: 'https://gitlab.com/a/b.git', ref: '' });
  assert.deepEqual(parseRepo('git@github.com:a/b.git'), { url: 'git@github.com:a/b.git', ref: '' });
  assert.deepEqual(parseRepo('/tmp/repo'), { url: '/tmp/repo', ref: '' });
  assert.equal(parseRepo(''), null);
  assert.equal(parseRepo('--upload-pack=evil'), null);
  assert.equal(parseRepo('a/b#-x'), null);
  assert.equal(parseRepo('just words here'), null);
  // The Branch field wins over "#ref" in the input.
  assert.deepEqual(parseRepo('someone/cool-ext', 'dev'), { url: 'https://github.com/someone/cool-ext.git', ref: 'dev' });
  assert.deepEqual(parseRepo('someone/cool-ext#v2', 'feature/x'), { url: 'https://github.com/someone/cool-ext.git', ref: 'feature/x' });
  assert.deepEqual(parseRepo('someone/cool-ext#v2', '  '), { url: 'https://github.com/someone/cool-ext.git', ref: 'v2' });
  assert.equal(parseRepo('a/b', '-x'), null);
});

test('findExtensions: one at the root, or one per folder (also under extensions/)', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mo-find-'));
  const single = path.join(root, 'single');
  writeExt(single, 'solo');
  assert.deepEqual(findExtensions(single).map((x) => [x.subdir, x.manifest.id]), [['', 'solo']]);

  const multi = path.join(root, 'multi');
  writeExt(path.join(multi, 'b-ext'), 'b-ext');
  writeExt(path.join(multi, 'a-ext'), 'a-ext');
  writeExt(path.join(multi, 'extensions', 'c-ext'), 'c-ext');
  fs.mkdirSync(path.join(multi, 'docs'));
  writeExt(path.join(multi, '.hidden'), 'hidden');
  assert.deepEqual(findExtensions(multi).map((x) => x.subdir), ['a-ext', 'b-ext', 'extensions/c-ext']);
});

test('official repo: installs everything, updates what changed, keeps uninstalled ones out', async () => {
  const repos = fs.mkdtempSync(path.join(os.tmpdir(), 'mo-repos-'));
  const official = makeRepo(repos, 'official', (d) => {
    writeExt(path.join(d, 'notes'), 'notes');
    writeExt(path.join(d, 'tasks'), 'tasks');
  });
  const { host, sources, make, data } = setup(official);
  await host.start();

  const first = await sources.refresh();
  assert.deepEqual(first.installed.sort(), ['notes', 'tasks']);
  assert.deepEqual(first.errors, []);
  assert.equal(sources.info('notes').official, true);
  assert.ok(fs.existsSync(path.join(data, 'extensions', 'notes', 'extension.json')));

  // Nothing changed: nothing to do.
  const again = await sources.refresh();
  assert.deepEqual([again.installed, again.updated], [[], []]);

  // A change in one folder updates only that one, and keeps it turned off if it was.
  await host.setEnabled('notes', false);
  commit(official, (d) => writeExt(path.join(d, 'notes'), 'notes', '1.1.0'));
  const upd = await sources.refresh();
  assert.deepEqual(upd.updated, ['notes']);
  const notes = host.list().find((e) => e.id === 'notes');
  assert.equal(notes.version, '1.1.0');
  assert.equal(notes.enabled, false);

  // Uninstalled: does not come back, even after the app opens again.
  await host.uninstall('tasks');
  sources.forget('tasks');
  commit(official, (d) => writeExt(path.join(d, 'new-one'), 'new-one'));
  const later = await make().refresh();
  assert.deepEqual(later.installed, ['new-one']);
  assert.equal(host.get('tasks'), undefined);

  // Installing it again by hand from the official repo brings it back for good.
  const res = await sources.install(official, ['tasks']);
  assert.deepEqual(res.installed, ['tasks']);
  assert.equal(sources.info('tasks').official, true);
});

test('an extension installed from elsewhere is not replaced by the official one', async () => {
  const repos = fs.mkdtempSync(path.join(os.tmpdir(), 'mo-repos-'));
  const official = makeRepo(repos, 'official', (d) => writeExt(path.join(d, 'notes'), 'notes', '1.0.0'));
  const mine = makeRepo(repos, 'mine', (d) => writeExt(d, 'notes', '9.0.0'));
  const { host, sources } = setup(official);
  await host.start();
  await sources.install(mine, ['']);
  await sources.refresh();
  assert.equal(host.list().find((e) => e.id === 'notes').version, '9.0.0');
  assert.equal(sources.info('notes').official, false);
});

test('third-party repos: preview, install some, update only when asked', async () => {
  const repos = fs.mkdtempSync(path.join(os.tmpdir(), 'mo-repos-'));
  const official = makeRepo(repos, 'official', () => fs.writeFileSync(path.join(repos, 'official', 'README.md'), 'none'));
  const multi = makeRepo(repos, 'multi', (d) => {
    writeExt(path.join(d, 'one'), 'one');
    writeExt(path.join(d, 'two'), 'two');
    writeExt(path.join(d, 'broken'), 'Bad Id');
  });
  const single = makeRepo(repos, 'single', (d) => writeExt(d, 'solo'));
  const { host, sources } = setup(official);
  await host.start();

  const pre = await sources.preview(multi);
  assert.deepEqual(pre.items.map((x) => [x.subdir, x.id, !!x.error]), [['broken', null, true], ['one', 'one', false], ['two', 'two', false]]);
  assert.equal(pre.official, false);

  const res = await sources.install(multi, ['two', 'broken']);
  assert.deepEqual(res.installed, ['two']);
  assert.equal(res.errors[0].subdir, 'broken');
  assert.deepEqual((await sources.install(single, [''])).installed, ['solo']);
  assert.equal((await sources.preview(multi)).items.find((x) => x.id === 'two').sameSource, true);

  // A change in the repo shows as an update; nothing is installed by itself.
  commit(multi, (d) => writeExt(path.join(d, 'two'), 'two', '2.0.0'));
  const check = await sources.refresh();
  assert.deepEqual(check.available, ['two']);
  assert.equal(sources.info('two').update, true);
  assert.equal(sources.info('solo').update, false);
  assert.equal(host.list().find((e) => e.id === 'two').version, '1.0.0');

  const up = await sources.update('two');
  assert.equal(up.ok, true);
  assert.equal(host.list().find((e) => e.id === 'two').version, '2.0.0');
  assert.equal(sources.info('two').update, false);
});

test('errors: bad input, empty repo, repo that does not exist', async () => {
  const repos = fs.mkdtempSync(path.join(os.tmpdir(), 'mo-repos-'));
  const empty = makeRepo(repos, 'empty', (d) => fs.writeFileSync(path.join(d, 'README.md'), 'nothing'));
  const { host, sources } = setup(path.join(repos, 'missing'));
  await host.start();
  assert.equal((await sources.preview('no way')).error, 'badRepo');
  assert.equal((await sources.preview(empty)).error, 'noExtensions');
  assert.equal((await sources.preview(path.join(repos, 'missing'))).error, 'gitFailed');
  const r = await sources.refresh();
  assert.equal(r.errors[0].error, 'gitFailed');
  assert.equal(sources.status().error.error, 'gitFailed');
  assert.equal(sources.status().busy, null);
});

test('branches: install from a branch, list them, switch an installed extension to another one', async () => {
  const repos = fs.mkdtempSync(path.join(os.tmpdir(), 'mo-repos-'));
  const official = makeRepo(repos, 'official', () => fs.writeFileSync(path.join(repos, 'official', 'README.md'), 'none'));
  const repo = makeRepo(repos, 'branchy', (d) => writeExt(d, 'branchy', '1.0.0'));
  git(repo, 'checkout', '-q', '-b', 'next');
  commit(repo, (d) => writeExt(d, 'branchy', '2.0.0-next'));
  git(repo, 'checkout', '-q', '-b', 'other');
  commit(repo, (d) => {
    fs.rmSync(path.join(d, 'extension.json'));
    writeExt(path.join(d, 'something'), 'something-else');
  });
  git(repo, 'checkout', '-q', 'main');
  const { host, sources } = setup(official);
  await host.start();

  // Preview of a branch: its extensions, and the repo's branches with the default first.
  const pre = await sources.preview(repo, 'next');
  assert.equal(pre.ref, 'next');
  assert.equal(pre.items[0].version, '2.0.0-next');
  assert.equal(pre.defaultBranch, 'main');
  assert.deepEqual(pre.branches, ['main', 'next', 'other']);

  const res = await sources.install(repo, [''], 'next');
  assert.deepEqual(res.installed, ['branchy']);
  assert.equal(sources.info('branchy').ref, 'next');
  assert.equal(host.list().find((e) => e.id === 'branchy').version, '2.0.0-next');

  // Updates come from the same branch.
  git(repo, 'checkout', '-q', 'next');
  commit(repo, (d) => writeExt(d, 'branchy', '2.1.0-next'));
  git(repo, 'checkout', '-q', 'main');
  assert.deepEqual((await sources.refresh()).available, ['branchy']);
  await sources.update('branchy');
  assert.equal(host.list().find((e) => e.id === 'branchy').version, '2.1.0-next');

  // Switch to the default branch (empty), and back.
  assert.deepEqual(await sources.branches('branchy'), { branches: ['main', 'next', 'other'], defaultBranch: 'main' });
  const back = await sources.switchRef('branchy', '');
  assert.equal(back.ok, true);
  assert.equal(sources.info('branchy').ref, '');
  assert.equal(host.list().find((e) => e.id === 'branchy').version, '1.0.0');

  // A branch without this extension, a bad name, an extension not from a repo.
  assert.equal((await sources.switchRef('branchy', 'other')).error, 'notInBranch');
  assert.equal(sources.info('branchy').ref, '');
  assert.equal((await sources.switchRef('branchy', '-bad')).error, 'badBranch');
  assert.equal((await sources.switchRef('nope', 'next')).error, 'notFromRepo');
  assert.equal((await sources.switchRef('branchy', 'missing-branch')).error, 'gitFailed');
});
