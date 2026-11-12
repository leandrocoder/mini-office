const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createRuns, lastAssistantText, clip } = require('../src/runs');

test('a execução começa só com o pedido dela e acaba no Stop', () => {
  const runs = createRuns();
  runs.add('a', { id: 'r1', message: 'Fix the login bug\n\nDetails here', cardId: 'c1' });
  assert.equal(runs.stop('a'), null); // Stop do pedido anterior: a execução ainda está na fila
  assert.equal(runs.prompt('a', 'something the user typed'), null);
  const started = runs.prompt('a', 'Fix the login bug Details here');
  assert.equal(started.id, 'r1');
  assert.equal(started.state, 'running');
  assert.equal(runs.waiting('a', true).state, 'waiting');
  assert.equal(runs.waiting('a', true), null); // já estava esperando
  assert.equal(runs.waiting('a', false).state, 'running');
  const done = runs.stop('a');
  assert.equal(done.cardId, 'c1');
  assert.equal(done.state, 'done');
  assert.deepEqual(runs.list('a'), []);
});

test('duas na fila: cada pedido começa a sua', () => {
  const runs = createRuns();
  runs.add('a', { id: 'r1', message: '[Mini Office] Task from Bob: write tests' });
  runs.add('a', { id: 'r2', message: 'Deploy the app' });
  assert.equal(runs.prompt('a', 'Deploy the app').id, 'r2');
  assert.equal(runs.stop('a').id, 'r2');
  assert.equal(runs.prompt('a', '[Mini Office] Task from Bob: write tests').id, 'r1');
  assert.deepEqual(runs.drop('a').map((r) => r.id), ['r1']);
  assert.deepEqual(runs.list('a'), []);
});

test('lê a última resposta do Claude e do Codex no histórico', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mo-runs-'));
  const claude = path.join(dir, 'c.jsonl');
  fs.writeFileSync(
    claude,
    [
      { type: 'user', message: { content: 'do it' } },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'Working on it.' }] } },
      { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash' }] } },
      { type: 'assistant', isSidechain: true, message: { content: [{ type: 'text', text: 'subagent' }] } },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'Done. Tests pass.' }] } },
      { type: 'system', subtype: 'stop' },
    ]
      .map((x) => JSON.stringify(x))
      .join('\n') + '\n',
  );
  assert.equal(lastAssistantText(claude), 'Done. Tests pass.');

  const codex = path.join(dir, 'x.jsonl');
  fs.writeFileSync(
    codex,
    [
      { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'hi' }] } },
      { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'All set.' }] } },
      { type: 'event_msg', payload: { type: 'token_count' } },
    ]
      .map((x) => JSON.stringify(x))
      .join('\n'),
  );
  assert.equal(lastAssistantText(codex), 'All set.');
  assert.equal(lastAssistantText(path.join(dir, 'missing.jsonl')), '');
});

test('corta respostas longas', () => {
  assert.equal(clip('abcdef', 4), 'abc…');
  assert.equal(clip('  ok  '), 'ok');
});
