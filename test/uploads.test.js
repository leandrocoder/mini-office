const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createUploads, safeName, MAX_CHUNK } = require('../src/uploads');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mo-uploads-'));

test('joins the chunks in order and returns the final path', () => {
  const up = createUploads(tmp());
  const data = Buffer.from('hello world, this is a file');
  const a = data.subarray(0, 12).toString('base64');
  const b = data.subarray(12).toString('base64');
  assert.deepStrictEqual(up.chunk('ag1', { uploadId: 'abcdef1', index: 0, total: 2, name: 'note.txt', data: a }), { ok: true, done: false });
  const done = up.chunk('ag1', { uploadId: 'abcdef1', index: 1, total: 2, name: 'note.txt', data: b });
  assert.ok(done.done);
  assert.match(path.basename(done.path), /^\d{8}-\d{6}-note\.txt$/);
  assert.strictEqual(path.dirname(done.path), up.dirOf('ag1'));
  assert.deepStrictEqual(fs.readFileSync(done.path), data);
});

test('rejects chunks out of order', () => {
  const up = createUploads(tmp());
  up.chunk('ag1', { uploadId: 'abcdef2', index: 0, total: 3, name: 'x', data: 'aGk=' });
  assert.strictEqual(up.chunk('ag1', { uploadId: 'abcdef2', index: 2, total: 3, name: 'x', data: 'aGk=' }).error, 'uploadFailed');
  assert.strictEqual(up.chunk('ag1', { uploadId: 'abcdef2', index: 1, total: 3, name: 'x', data: 'aGk=' }).error, 'uploadFailed');
});

test('rejects bad input', () => {
  const up = createUploads(tmp());
  assert.strictEqual(up.chunk('ag1', { uploadId: '../x', index: 0, total: 1, data: '' }).error, 'uploadFailed');
  assert.strictEqual(up.chunk('ag1', { uploadId: 'abcdef3', index: 0, total: 1, data: 'not base64!' }).error, 'uploadFailed');
  assert.strictEqual(up.chunk('ag1', { uploadId: 'abcdef3', index: 0, total: 1, data: 'A'.repeat(MAX_CHUNK + 4) }).error, 'uploadFailed');
  assert.strictEqual(up.chunk('ag1', { uploadId: 'abcdef3', index: 0, total: 99999, data: '' }).error, 'uploadFailed');
});

test('safeName keeps the file inside the folder', () => {
  assert.strictEqual(safeName('../../etc/passwd'), 'passwd');
  assert.strictEqual(safeName('.bashrc'), 'bashrc');
  assert.strictEqual(safeName('foto da praia.jpg'), 'foto da praia.jpg');
  assert.strictEqual(safeName(''), 'file');
  assert.strictEqual(safeName('a/b\\c:d.png'), 'b_c_d.png');
});
