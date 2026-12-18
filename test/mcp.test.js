const test = require('node:test');
const assert = require('node:assert');
const { toContent, handleMessage } = require('../src/mcp');

const board = { office: 'broto', cards: [{ id: '1', title: 'Card' }] };
const wrap = (text) => ({ content: [{ type: 'text', text }] });

test('texto comum passa igual', () => {
  assert.deepStrictEqual(toContent('Entregue.'), [{ type: 'text', text: 'Entregue.' }]);
});

test('resposta MCP embrulhada duas vezes vira o quadro direto', () => {
  const inner = JSON.stringify(board);
  const twice = wrap(JSON.stringify(wrap(inner)));
  assert.deepStrictEqual(toContent(twice), [{ type: 'text', text: inner }]);
  assert.deepStrictEqual(toContent(JSON.stringify(twice)), [{ type: 'text', text: inner }]);
});

test('JSON que não é resposta MCP fica como está', () => {
  const text = JSON.stringify(board);
  assert.deepStrictEqual(toContent(text), [{ type: 'text', text }]);
  assert.deepStrictEqual(toContent(board), [{ type: 'text', text: JSON.stringify(board, null, 1) }]);
});

test('conteúdo com mais de um item passa inteiro', () => {
  const content = [{ type: 'text', text: 'a' }, { type: 'image', data: 'x', mimeType: 'image/png' }];
  assert.deepStrictEqual(toContent({ content }), content);
});

test('tools/call devolve o conteúdo desembrulhado', async () => {
  const tools = [{ name: 'list_tasks', run: () => wrap(JSON.stringify(wrap('quadro'))) }];
  const r = await handleMessage({ id: 1, method: 'tools/call', params: { name: 'list_tasks' } }, tools);
  assert.deepStrictEqual(r.result.content, [{ type: 'text', text: 'quadro' }]);
});
