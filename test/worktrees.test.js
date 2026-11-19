const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const wt = require('../src/worktrees');

const GIT_ENV = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
const sh = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { env: GIT_ENV, encoding: 'utf8' }).trim();

function repo() {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mo-wt-')));
  const root = path.join(tmp, 'app');
  fs.mkdirSync(path.join(root, 'web'), { recursive: true });
  sh(root, 'init', '-q', '-b', 'main');
  sh(root, 'config', 'user.name', 't');
  sh(root, 'config', 'user.email', 't@t');
  fs.writeFileSync(path.join(root, 'web', 'a.txt'), 'one\n');
  sh(root, 'add', '-A');
  sh(root, 'commit', '-q', '-m', 'init');
  return { tmp, root, baseDir: path.join(tmp, 'worktrees') };
}

test('slug', () => {
  assert.equal(wt.slug('Ana Clara!'), 'ana-clara');
  assert.equal(wt.slug('João'), 'joao');
  assert.equal(wt.slug('***'), 'agent');
});

test('cria o worktree do agente na mesma subpasta e reaproveita depois', async () => {
  const { root, baseDir } = repo();
  const agent = { id: 'abcd1234-x', name: 'Ana', cwd: path.join(root, 'web') };
  const made = await wt.ensure({ baseDir, agent });
  assert.equal(made.branch, 'mini-office/ana-abcd');
  assert.equal(made.base, 'main');
  assert.equal(made.cwd, path.join(made.path, 'web'));
  assert.ok(fs.existsSync(path.join(made.cwd, 'a.txt')));
  assert.equal(sh(made.path, 'symbolic-ref', '--short', 'HEAD'), 'mini-office/ana-abcd');
  assert.equal(made.created, true);
  const { created, ...saved } = made;
  const again = await wt.ensure({ baseDir, agent, existing: saved });
  assert.deepEqual(again, saved); // já existe: não é criado de novo
});

test('fora de um repo não cria nada', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mo-wt-'));
  assert.deepEqual(await wt.ensure({ baseDir: tmp, agent: { id: 'abcd', name: 'x', cwd: tmp } }), { error: 'notRepo' });
});

test('mudanças, commit e merge na base', async () => {
  const { root, baseDir } = repo();
  const made = await wt.ensure({ baseDir, agent: { id: 'ffff0000', name: 'Bo', cwd: root } });
  fs.writeFileSync(path.join(made.path, 'web', 'a.txt'), 'one\ntwo\n');
  fs.writeFileSync(path.join(made.path, 'new.txt'), 'hi\n');

  let c = await wt.changes({ dir: made.path, base: made.base });
  assert.deepEqual(
    c.files.map((f) => [f.status, f.path]),
    [
      ['modified', 'web/a.txt'],
      ['untracked', 'new.txt'],
    ],
  );
  assert.match(c.diff, /\+two/);
  assert.match(c.diff, /\+\+\+ b\/new.txt\n@@ -0,0 \+1,1 @@\n\+hi/);
  assert.equal(c.dirty, true);

  assert.deepEqual(await wt.mergeIntoBase(made), { error: 'agentDirty' });
  assert.deepEqual(await wt.commitAll(made.path, ''), { error: 'emptyMessage' });
  assert.deepEqual(await wt.commitAll(made.path, 'Add two'), { ok: true });
  assert.deepEqual(await wt.commitAll(made.path, 'again'), { error: 'nothingToCommit' });

  c = await wt.changes({ dir: made.path, base: made.base });
  assert.equal(c.dirty, false);
  assert.deepEqual(c.commits.map((x) => x.subject), ['Add two']);
  assert.equal(c.files.length, 2); // o que mudou desde a base continua aparecendo

  fs.writeFileSync(path.join(root, 'web', 'a.txt'), 'local edit\n');
  assert.deepEqual(await wt.mergeIntoBase(made), { error: 'baseDirty' });
  sh(root, 'checkout', '-q', '--', '.');
  assert.deepEqual(await wt.mergeIntoBase(made), { ok: true });
  assert.equal(fs.readFileSync(path.join(root, 'new.txt'), 'utf8'), 'hi\n');
});

test('conflito no merge desfaz e avisa', async () => {
  const { root, baseDir } = repo();
  const made = await wt.ensure({ baseDir, agent: { id: 'eeee0000', name: 'Cy', cwd: root } });
  fs.writeFileSync(path.join(made.path, 'web', 'a.txt'), 'agent\n');
  await wt.commitAll(made.path, 'agent change');
  fs.writeFileSync(path.join(root, 'web', 'a.txt'), 'main\n');
  sh(root, 'commit', '-q', '-am', 'main change');
  const r = await wt.mergeIntoBase(made);
  assert.equal(r.error, 'conflict');
  assert.equal(sh(root, 'status', '--porcelain'), '');
});

test('remover só sai com o worktree limpo e mantém o branch', async () => {
  const { root, baseDir } = repo();
  const made = await wt.ensure({ baseDir, agent: { id: 'dddd0000', name: 'Di', cwd: root } });
  fs.writeFileSync(path.join(made.path, 'x.txt'), 'x\n');
  assert.equal((await wt.remove(made)).error, 'dirty');
  fs.rmSync(path.join(made.path, 'x.txt'));
  assert.deepEqual(await wt.remove(made), { ok: true });
  assert.ok(!fs.existsSync(made.path));
  assert.match(sh(root, 'branch', '--list', made.branch), /mini-office\/di-dddd/);
});

test('prefixo do branch: aceita o comum e recusa o que quebraria o nome', () => {
  assert.equal(wt.cleanPrefix('feature/'), 'feature/');
  assert.equal(wt.cleanPrefix(' agents/ '), 'agents/');
  assert.equal(wt.cleanPrefix(''), '');
  for (const bad of ['/x', '-x', 'a..b', 'a//b', 'has space', 'x~y', 'a'.repeat(41)]) assert.equal(wt.cleanPrefix(bad), null, bad);
});

test('usa o prefixo escolhido no branch novo', async () => {
  const { root, baseDir } = repo();
  const made = await wt.ensure({ baseDir, agent: { id: 'bbbb0000', name: 'Eva', cwd: root }, prefix: 'feature/' });
  assert.equal(made.branch, 'feature/eva-bbbb');
});

test('changes e commit só nos arquivos do agente (only)', async () => {
  const { root } = repo();
  fs.writeFileSync(path.join(root, 'web', 'a.txt'), 'agent\n');
  fs.writeFileSync(path.join(root, 'web', 'mine.txt'), 'new\n');
  fs.writeFileSync(path.join(root, 'other.txt'), 'someone else\n');
  let c = await wt.changes({ dir: root, only: ['web/a.txt', 'web/mine.txt'] });
  assert.deepEqual(c.files.map((f) => f.path).sort(), ['web/a.txt', 'web/mine.txt']);
  assert.ok(!c.diff.includes('other.txt'));
  assert.equal(c.dirty, true);

  assert.deepEqual(await wt.commitAll(root, 'agent work', ['web/a.txt', 'web/mine.txt']), { ok: true });
  assert.equal(sh(root, 'show', '--name-only', '--format=', 'HEAD').split('\n').sort().join(','), 'web/a.txt,web/mine.txt');
  assert.equal(sh(root, 'status', '--porcelain'), '?? other.txt');

  c = await wt.changes({ dir: root, only: ['web/a.txt', 'web/mine.txt'] });
  assert.equal(c.files.length, 0);
  assert.equal(c.dirty, false);
  assert.deepEqual((await wt.changes({ dir: root, only: [] })).files, []);
  assert.deepEqual(await wt.commitAll(root, 'x', []), { error: 'nothingToCommit' });
});
