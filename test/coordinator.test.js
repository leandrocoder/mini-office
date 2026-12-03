const test = require('node:test');
const assert = require('node:assert');
const co = require('../src/coordinator');

test('limpa a configuração do coordenador', () => {
  assert.equal(co.cleanConfig(null), null);
  assert.equal(co.cleanConfig({ agentId: 'x' }, ['a']), null);
  assert.deepEqual(co.cleanConfig({ agentId: 'a' }, ['a']), { agentId: 'a', approvals: true, everyMinutes: 15 });
  assert.deepEqual(co.cleanConfig({ agentId: 'a', approvals: false, everyMinutes: 0 }), { agentId: 'a', approvals: false, everyMinutes: 0 });
  assert.equal(co.cleanConfig({ agentId: 'a', everyMinutes: 7 }).everyMinutes, 15);
});

test('pedido de aprovação mostra ferramenta, opções e tela', () => {
  const text = co.formatInbox([
    {
      type: 'approval',
      agentId: 'ana1',
      name: 'Ana',
      task: 'Corrigir o login',
      tool: { tool: 'Bash', detail: 'npm test' },
      menu: { selected: 1, options: [{ n: 1, label: 'Yes' }, { n: 2, label: 'No' }] },
      screen: 'Do you want to run npm test?',
    },
    { type: 'stuck', agentId: 'bia', name: 'Bia', kind: 'loop' },
  ]);
  assert.ok(text.startsWith(co.MARK));
  assert.match(text, /Ana \(id ana1\) is asking for approval/);
  assert.match(text, /Tool: Bash\n```\nnpm test\n```/);
  assert.match(text, /1\. Yes {2}\(selected\)/);
  assert.match(text, /answer_approval/);
  assert.match(text, /Bia \(id bia\) looks stuck/);
  assert.equal(co.formatInbox([{ type: '???' }]), '');
});

test('últimas linhas da tela sem vazias repetidas', () => {
  assert.equal(co.screenTail(['a', '', '', 'b  ', 'c'], 4), 'b\nc');
  assert.equal(co.screenTail(['a', '', 'b'], 3), 'a\n\nb');
});

test('ronda: aponta o que precisa de atenção e muda o resumo só quando algo muda', () => {
  const now = Date.now();
  const snapshot = {
    now,
    agents: [
      { id: 'a', name: 'Ana', inOffice: true, idleSince: now - 20 * 60000 },
      { id: 'b', name: 'Bia', inOffice: true, waiting: true, doing: 'Chamando você' },
      { id: 'c', name: 'Caio', inOffice: false },
    ],
    cards: [
      { id: '1', title: 'Tela de login', column: 'todo', columnName: 'To do' },
      { id: '2', title: 'API', column: 'b', columnName: 'Bia', startedAt: now - 3 * 3600000, runState: 'running' },
      { id: '3', title: 'Docs', column: 'c', columnName: 'Caio', runState: 'review' },
      { id: '4', title: 'Velho', column: 'done', columnName: 'Done' },
    ],
  };
  assert.deepEqual(co.issues(snapshot), [
    'Bia is waiting for an answer',
    '1 card(s) in To do while someone is free',
    '"API" running for a long time',
    '"Docs" finished, waiting for review',
  ]);
  const text = co.formatRound(snapshot);
  assert.match(text, /Ana \(id a\): free for 20 min/);
  assert.match(text, /Bia \(id b\): WAITING/);
  assert.match(text, /\[1\] Tela de login/);
  assert.doesNotMatch(text, /Velho/);
  const before = co.digest(snapshot);
  assert.equal(co.digest({ ...snapshot }), before);
  assert.notEqual(co.digest({ ...snapshot, cards: snapshot.cards.slice(1) }), before);
  assert.deepEqual(co.issues({ now, agents: [{ id: 'a', name: 'Ana', inOffice: true }], cards: [] }), []);
});
