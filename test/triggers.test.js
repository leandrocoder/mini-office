const test = require('node:test');
const assert = require('node:assert');
const { events, diff, cleanTrigger, describe } = require('../extensions/tasks/triggers');

test('CI falhou: só PRs com check falhando, de novo a cada commit', () => {
  const prs = [
    { number: 1, title: 'ok', url: 'u1', headRefOid: 'a', statusCheckRollup: [{ conclusion: 'SUCCESS' }] },
    { number: 2, title: 'bad', url: 'u2', headRefOid: 'b', statusCheckRollup: [{ conclusion: 'SUCCESS' }, { conclusion: 'FAILURE' }] },
    { number: 3, title: 'status', url: 'u3', headRefOid: 'c', statusCheckRollup: [{ state: 'ERROR' }] },
    { number: 4, title: 'none', url: 'u4', headRefOid: 'd' },
  ];
  assert.deepEqual(
    events('ciFailed', prs).map((e) => e.key),
    ['ci:2:b', 'ci:3:c'],
  );
});

test('a primeira consulta só registra; depois dispara o que é novo', () => {
  const first = diff({ type: 'issueAssigned' }, events('issueAssigned', [{ number: 7, title: 'x', url: 'u' }]));
  assert.deepEqual(first, { fresh: [], seen: ['issue:7'] });
  const second = diff({ type: 'issueAssigned', seen: first.seen }, events('issueAssigned', [
    { number: 7, title: 'x', url: 'u' },
    { number: 9, title: 'new', url: 'u9' },
  ]));
  assert.deepEqual(second.fresh.map((e) => e.number), [9]);
  assert.deepEqual(second.seen, ['issue:7', 'issue:9']);
  const third = diff({ type: 'issueAssigned', seen: second.seen }, []);
  assert.deepEqual(third.fresh, []);
});

test('trocar o tipo começa do zero', () => {
  const prev = { type: 'ciFailed', seen: ['ci:1:a'] };
  assert.equal(cleanTrigger({ type: 'ciFailed' }, prev), prev);
  assert.deepEqual(cleanTrigger({ type: 'reviewRequested' }, prev), { type: 'reviewRequested' });
  assert.equal(cleanTrigger({ type: 'nope' }, prev), null);
  assert.equal(cleanTrigger(null, prev), null);
});

test('texto do evento', () => {
  assert.equal(describe('reviewRequested', { number: 5, title: 'Fix', url: 'https://x/5' }), 'Review requested on PR #5: Fix\nhttps://x/5');
});
