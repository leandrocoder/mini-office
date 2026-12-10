const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { ensureDeps, needsInstall, depsHash } = require('../src/extension-deps');

function extDir(pkg, lock) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mo-deps-'));
  if (pkg) fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(pkg));
  if (lock) fs.writeFileSync(path.join(dir, 'package-lock.json'), lock);
  return dir;
}

// A stand-in for npm: records the call and makes node_modules.
function fakeNpm(calls, { fail } = {}) {
  return async (args, { cwd }) => {
    calls.push(args);
    if (fail) {
      const err = new Error(fail);
      err.code = fail === 'missing' ? 'noNpm' : 'npmFailed';
      throw err;
    }
    fs.mkdirSync(path.join(cwd, 'node_modules', 'left-pad'), { recursive: true });
  };
}

test('nothing to do without dependencies', async () => {
  const calls = [];
  for (const dir of [extDir(null), extDir({ name: 'x' }), extDir({ dependencies: {} }), extDir({ devDependencies: { a: '1' } })]) {
    assert.equal(depsHash(dir), null);
    assert.equal(needsInstall(dir), false);
    assert.equal(await ensureDeps(dir, { npm: fakeNpm(calls) }), null);
  }
  assert.deepEqual(calls, []);
});

test('installs only dependencies, without scripts, once per package.json', async () => {
  const calls = [];
  const dir = extDir({ dependencies: { 'left-pad': '^1.3.0' }, devDependencies: { mocha: '1' } });
  assert.equal(needsInstall(dir), true);
  assert.equal(await ensureDeps(dir, { npm: fakeNpm(calls) }), null);
  assert.deepEqual(calls, [['install', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund', '--no-package-lock']]);
  assert.equal(needsInstall(dir), false);
  await ensureDeps(dir, { npm: fakeNpm(calls) });
  assert.equal(calls.length, 1);

  // A new dependency: installs again.
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ dependencies: { 'left-pad': '^1.3.0', qrcode: '^1.5.4' } }));
  assert.equal(needsInstall(dir), true);
  await ensureDeps(dir, { npm: fakeNpm(calls) });
  assert.equal(calls.length, 2);
});

test('with a lock it uses npm ci, and a changed lock installs again', async () => {
  const calls = [];
  const dir = extDir({ dependencies: { 'left-pad': '1.3.0' } }, '{"lockfileVersion":3}');
  await ensureDeps(dir, { npm: fakeNpm(calls) });
  assert.deepEqual(calls[0], ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund']);
  fs.writeFileSync(path.join(dir, 'package-lock.json'), '{"lockfileVersion":3,"x":1}');
  assert.equal(needsInstall(dir), true);
});

test('npm missing or failing: an error, and it tries again next time', async () => {
  const dir = extDir({ dependencies: { 'left-pad': '1.3.0' } });
  assert.deepEqual(await ensureDeps(dir, { npm: fakeNpm([], { fail: 'missing' }) }), { error: 'noNpm', detail: 'missing' });
  assert.deepEqual(await ensureDeps(dir, { npm: fakeNpm([], { fail: 'E404' }) }), { error: 'npmFailed', detail: 'E404' });
  assert.equal(needsInstall(dir), true);
});
