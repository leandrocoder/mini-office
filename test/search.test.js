const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { searchSessions, snippet } = require('../src/search');

const line = (x) => JSON.stringify(x) + '\n';

test('acha pedidos e respostas, sem acento e sem diferença de maiúsculas', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mo-search-'));
  const file = path.join(dir, 'a.jsonl');
  fs.writeFileSync(
    file,
    line({ type: 'user', timestamp: '2026-11-10T10:00:00Z', message: { content: 'Arrume a paginação do relatório' } }) +
      line({ type: 'user', message: { content: [{ type: 'tool_result', content: 'paginação in a tool result' }] } }) +
      line({ type: 'user', message: { content: '<system-reminder>paginacao</system-reminder>' } }) +
      line({ type: 'assistant', isSidechain: true, message: { content: [{ type: 'text', text: 'subagent paginacao' }] } }) +
      line({ type: 'assistant', timestamp: '2026-11-10T10:05:00Z', message: { content: [{ type: 'text', text: 'Pronto, a PAGINAÇÃO funciona.' }] } }),
  );
  const codex = path.join(dir, 'b.jsonl');
  fs.writeFileSync(codex, line({ type: 'response_item', timestamp: 'x', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'paginacao ok' }] } }));
  const hits = searchSessions(
    [
      { file, agentId: 'a1' },
      { file: codex, agentId: 'a2' },
      { file: path.join(dir, 'missing.jsonl'), agentId: 'a3' },
    ],
    'paginacao',
  );
  assert.deepEqual(
    hits.map((h) => [h.agentId, h.role]).sort(),
    [
      ['a1', 'assistant'],
      ['a1', 'user'],
      ['a2', 'assistant'],
    ],
  );
  assert.deepEqual(searchSessions([{ file, agentId: 'a1' }], 'x'), []); // termo curto demais
});

test('trecho em volta do termo', () => {
  const text = `${'a'.repeat(100)} alvo ${'b'.repeat(300)}`;
  const s = snippet(text, 'ALVO');
  assert.ok(s.startsWith('…'));
  assert.ok(s.includes('alvo'));
  assert.ok(s.endsWith('…'));
});
