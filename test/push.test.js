const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createPush, cleanSubscription } = require('../src/push');

const SUB = { endpoint: 'https://push.example.com/abc', keys: { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) } };
const sub = (n) => ({ ...SUB, endpoint: `${SUB.endpoint}${n}` });

function setup(send) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'push-test-'));
  const file = path.join(dir, 'push.json');
  const sent = [];
  const push = createPush({ file, subject: 'https://example.com', send: send || ((s, body, opts) => sent.push({ s, body: JSON.parse(body), opts })) });
  return { push, file, sent };
}

test('keeps the VAPID keys between runs', () => {
  const { push, file } = setup();
  const key = push.publicKey();
  assert.match(key, /^[\w-]{80,}$/);
  assert.strictEqual(createPush({ file }).publicKey(), key);
  assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600);
});

test('rejects bad subscriptions', () => {
  assert.strictEqual(cleanSubscription(null), null);
  assert.strictEqual(cleanSubscription({ ...SUB, endpoint: 'http://push.example.com/x' }), null);
  assert.strictEqual(cleanSubscription({ ...SUB, keys: { p256dh: 'x', auth: 'y' } }), null);
  assert.deepStrictEqual(cleanSubscription({ ...SUB, extra: 1 }), SUB);
});

test('subscribes once per endpoint and unsubscribes', () => {
  const { push } = setup();
  assert.ok(push.subscribe(SUB));
  assert.ok(push.subscribe(SUB));
  assert.strictEqual(push.count(), 1);
  assert.ok(push.has(SUB.endpoint));
  assert.ok(push.unsubscribe(SUB.endpoint));
  assert.strictEqual(push.count(), 0);
});

test('sends to every phone, or only to one', async () => {
  const { push, sent } = setup();
  push.subscribe(sub(1));
  push.subscribe(sub(2));
  assert.strictEqual(await push.notify({ title: 'Ana', body: 'Done', agentId: 'a1', tag: 'a1' }), 2);
  assert.deepStrictEqual(sent[0].body, { title: 'Ana', body: 'Done', agentId: 'a1', tag: 'a1' });
  assert.strictEqual(sent[0].opts.vapidDetails.subject, 'https://example.com');
  assert.strictEqual(await push.notify({ title: 'x' }, { only: sub(1).endpoint }), 1);
  assert.strictEqual(sent.at(-1).s.endpoint, sub(1).endpoint);
});

test('drops a subscription the push service says is gone', async () => {
  const { push } = setup((s) => {
    if (s.endpoint.endsWith('1')) throw Object.assign(new Error('gone'), { statusCode: 410 });
  });
  push.subscribe(sub(1));
  push.subscribe(sub(2));
  assert.strictEqual(await push.notify({ title: 'x' }), 1);
  assert.ok(!push.has(sub(1).endpoint));
  assert.ok(push.has(sub(2).endpoint));
});

test('clear removes every phone', () => {
  const { push } = setup();
  push.subscribe(sub(1));
  push.clear();
  assert.strictEqual(push.count(), 0);
});
