const test = require('node:test');
const assert = require('node:assert');
const prs = require('../src/prs');

test('checks: fail wins, then pending, then pass; none without checks', () => {
  assert.strictEqual(prs.checksState([]), 'none');
  assert.strictEqual(prs.checksState(undefined), 'none');
  assert.strictEqual(prs.checksState([{ conclusion: 'SUCCESS' }, { state: 'SUCCESS' }]), 'pass');
  assert.strictEqual(prs.checksState([{ conclusion: 'SUCCESS' }, { status: 'IN_PROGRESS', conclusion: '' }]), 'pending');
  assert.strictEqual(prs.checksState([{ state: 'PENDING' }, { conclusion: 'FAILURE' }]), 'fail');
  assert.strictEqual(prs.checksState([{ conclusion: 'SKIPPED' }, { conclusion: 'NEUTRAL' }]), 'pass');
});

test('summarize keeps valid PRs, newest first', () => {
  const list = prs.summarize([
    { number: 7, title: 'Old', url: 'https://github.com/a/b/pull/7', isDraft: true, headRefName: 'x', reviewDecision: 'APPROVED', statusCheckRollup: [] },
    { number: 12, title: 'New', url: 'https://github.com/a/b/pull/12', reviewDecision: '' },
    { number: 'x', url: 'https://github.com/a/b/pull/1' },
    { number: 3, url: 'javascript:alert(1)' },
  ]);
  assert.deepStrictEqual(
    list.map((p) => [p.number, p.draft, p.review, p.checks]),
    [
      [12, false, null, 'none'],
      [7, true, 'approved', 'none'],
    ],
  );
  assert.deepStrictEqual(prs.summarize(null), []);
});

test('list caches per folder, shares a running query and refetches on force', async () => {
  let calls = 0;
  const run = async () => ({ prs: [{ n: ++calls }] });
  const cwd = `/tmp/prs-test-${Date.now()}`;
  const [a, b] = await Promise.all([prs.list(cwd, {}, { run }), prs.list(cwd, {}, { run })]);
  assert.strictEqual(calls, 1);
  assert.strictEqual(a, b);
  await prs.list(cwd, {}, { run });
  assert.strictEqual(calls, 1);
  await prs.list(cwd, {}, { run, force: true });
  assert.strictEqual(calls, 2);
  await prs.list(cwd, {}, { run, now: Date.now() + 61000 });
  assert.strictEqual(calls, 3);
  const failed = await prs.list(`${cwd}-x`, {}, { run: () => Promise.reject(new Error('boom')) });
  assert.deepStrictEqual(failed, { error: 'failed', prs: [] });
});
