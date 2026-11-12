const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const cp = require('../src/checkpoints');

const sh = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
const read = (dir, f) => fs.readFileSync(path.join(dir, f), 'utf8');

function repo() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mo-cp-')));
  sh(root, 'init', '-q', '-b', 'main');
  sh(root, 'config', 'user.name', 't');
  sh(root, 'config', 'user.email', 't@t');
  fs.writeFileSync(path.join(root, 'a.txt'), 'one\n');
  fs.writeFileSync(path.join(root, '.gitignore'), 'secret.env\n');
  sh(root, 'add', '-A');
  sh(root, 'commit', '-q', '-m', 'init');
  return root;
}

test('foto inclui arquivos sem commit e não repete quando nada mudou', async () => {
  const root = repo();
  fs.writeFileSync(path.join(root, 'b.txt'), 'draft\n');
  const first = await cp.create(root, 'agent-1', 'Fix the bug');
  assert.ok(first.id);
  assert.equal(sh(root, 'show', `${first.id}:b.txt`), 'draft');
  assert.equal(sh(root, 'status', '--porcelain'), '?? b.txt'); // index e arquivos intactos
  const again = await cp.create(root, 'agent-1', 'Same');
  assert.equal(again.id, first.id);
  assert.equal((await cp.list(root, 'agent-1')).length, 1);
  assert.equal((await cp.list(root, 'other')).length, 0);
});

test('voltar desfaz arquivos, arquivos novos e commits, e dá para desfazer a volta', async () => {
  const root = repo();
  fs.writeFileSync(path.join(root, 'secret.env'), 'KEY=1\n');
  const start = await cp.create(root, 'a', 'start');
  const headBefore = sh(root, 'rev-parse', 'HEAD');

  // o agente trabalha: muda, cria, apaga e faz commit
  fs.writeFileSync(path.join(root, 'a.txt'), 'changed\n');
  fs.writeFileSync(path.join(root, 'new.txt'), 'new\n');
  sh(root, 'add', '-A');
  sh(root, 'commit', '-q', '-m', 'agent work');
  fs.writeFileSync(path.join(root, 'later.txt'), 'uncommitted\n');

  const r = await cp.restore(root, 'a', start.id);
  assert.equal(r.ok, true);
  assert.equal(sh(root, 'rev-parse', 'HEAD'), headBefore);
  assert.equal(read(root, 'a.txt'), 'one\n');
  assert.ok(!fs.existsSync(path.join(root, 'new.txt')));
  assert.ok(!fs.existsSync(path.join(root, 'later.txt')));
  assert.equal(read(root, 'secret.env'), 'KEY=1\n'); // ignorado: não é tocado
  assert.equal(sh(root, 'status', '--porcelain'), '');

  // desfazer a volta
  const undo = await cp.restore(root, 'a', r.before);
  assert.equal(undo.ok, true);
  assert.equal(read(root, 'a.txt'), 'changed\n');
  assert.equal(read(root, 'later.txt'), 'uncommitted\n');
  assert.equal(sh(root, 'log', '-1', '--format=%s'), 'agent work');
});

test('guarda só os últimos', async () => {
  const root = repo();
  for (let i = 0; i < 5; i++) {
    fs.writeFileSync(path.join(root, 'a.txt'), `v${i}\n`);
    await cp.create(root, 'k', `v${i}`);
  }
  await cp.prune(root, 'k', 3);
  const left = await cp.list(root, 'k');
  assert.deepEqual(left.map((c) => c.label), ['v4', 'v3', 'v2']);
});

test('fora de um repo não faz nada', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mo-cp-'));
  assert.equal(await cp.create(dir, 'a', 'x'), null);
  assert.deepEqual(await cp.restore(dir, 'a', 'abc'), { error: 'notRepo' });
});

test('create respeita quantos guardar', async () => {
  const root = repo();
  for (let i = 0; i < 4; i++) {
    fs.writeFileSync(path.join(root, 'a.txt'), `w${i}\n`);
    await cp.create(root, 'q', `w${i}`, 2);
  }
  assert.deepEqual((await cp.list(root, 'q')).map((c) => c.label), ['w3', 'w2']);
});
