const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const path = require('path');
const { pathFromTool, filesFromTool, existingDir } = require('../src/workdir');

const CWD = '/work/acme';

test('edits and writes give the file path', () => {
  assert.equal(pathFromTool('Edit', { file_path: '/work/acme/api/src/a.js' }, CWD), '/work/acme/api/src/a.js');
  assert.equal(pathFromTool('Write', { file_path: 'web/index.html' }, CWD), '/work/acme/web/index.html');
  assert.equal(pathFromTool('NotebookEdit', { notebook_path: 'data/n.ipynb' }, CWD), '/work/acme/data/n.ipynb');
});

test('reading and searching do not count', () => {
  assert.equal(pathFromTool('Read', { file_path: '/work/acme/api/a.js' }, CWD), null);
  assert.equal(pathFromTool('Grep', { path: '/work/acme/api' }, CWD), null);
});

test('bash only counts a leading cd', () => {
  assert.equal(pathFromTool('Bash', { command: 'cd api && npm test' }, CWD), '/work/acme/api');
  assert.equal(pathFromTool('Bash', { command: 'cd "my repo"; ls' }, CWD), '/work/acme/my repo');
  assert.equal(pathFromTool('Bash', { command: 'cd ~/x' }, CWD), path.join(os.homedir(), 'x'));
  assert.equal(pathFromTool('Bash', { command: 'npm test' }, CWD), null);
});

test('codex patches and workdir', () => {
  const patch = '*** Begin Patch\n*** Update File: web/src/app.ts\n@@\n';
  assert.equal(pathFromTool('apply_patch', { command: patch }, CWD), '/work/acme/web/src/app.ts');
  assert.equal(pathFromTool('exec_command', { cmd: 'ls', workdir: '/work/acme/api' }, CWD), '/work/acme/api');
});

test('existingDir walks up to a folder that exists', () => {
  assert.equal(existingDir(path.join(__dirname, 'nope', 'new.js')), __dirname);
});

test('filesFromTool lists every file a write touches', () => {
  assert.deepEqual(filesFromTool('Edit', { file_path: 'api/a.js' }, CWD), ['/work/acme/api/a.js']);
  const patch = '*** Begin Patch\n*** Update File: web/a.ts\n*** Move to: web/b.ts\n@@\n*** Add File: api/c.js\n+x\n*** Delete File: web/a.ts\n';
  assert.deepEqual(filesFromTool('apply_patch', { command: patch }, CWD), ['/work/acme/web/a.ts', '/work/acme/web/b.ts', '/work/acme/api/c.js']);
  assert.deepEqual(filesFromTool('Bash', { command: 'cd api && sed -i x a.js' }, CWD), []);
  assert.deepEqual(filesFromTool('Read', { file_path: 'a.js' }, CWD), []);
});
