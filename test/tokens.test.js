const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { readUsage, sum, agentSummary, short } = require('../src/tokens');

const line = (x) => JSON.stringify(x) + '\n';
const usage = (id, ts, u) => line({ type: 'assistant', timestamp: ts, message: { id, usage: u, content: [] } });

test('Claude: conta cada resposta uma vez e lê só o que entrou depois', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mo-tok-')), 's.jsonl');
  const u = { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000 };
  fs.writeFileSync(file, usage('m1', '2026-11-10T10:00:00Z', u) + usage('m1', '2026-11-10T10:00:00Z', u) + line({ type: 'user' }));
  assert.deepEqual(sum(readUsage(file)), { input: 10, output: 5, cacheWrite: 100, cacheRead: 1000, tokens: 115 });
  // linha pela metade: só conta quando terminar
  const next = usage('m2', '2026-11-12T10:00:00Z', { input_tokens: 1, output_tokens: 1 });
  fs.appendFileSync(file, next.slice(0, 20));
  assert.equal(readUsage(file).length, 1);
  fs.appendFileSync(file, next.slice(20));
  assert.equal(readUsage(file).length, 2);
  const all = agentSummary([file], Date.parse('2026-11-12T12:00:00Z'));
  assert.equal(all.all.tokens, 117);
  assert.equal(all.week.tokens, 117);
});

test('Codex: entrada sem a parte que veio do cache', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mo-tok-')), 'x.jsonl');
  fs.writeFileSync(
    file,
    line({
      timestamp: '2026-11-11T02:07:42Z',
      type: 'event_msg',
      payload: { type: 'token_count', info: { last_token_usage: { input_tokens: 26046, cached_input_tokens: 16256, output_tokens: 404 } } },
    }),
  );
  assert.deepEqual(sum(readUsage(file)), { input: 9790, output: 404, cacheWrite: 0, cacheRead: 16256, tokens: 10194 });
});

test('números curtos', () => {
  assert.equal(short(999), '999');
  assert.equal(short(1234), '1.2k');
  assert.equal(short(45678), '46k');
  assert.equal(short(3400000), '3.4M');
  assert.equal(short(34000000), '34M');
});
