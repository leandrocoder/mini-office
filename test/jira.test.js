const test = require('node:test');
const assert = require('node:assert');
const jira = require('../extensions/tasks/jira');

const todo = { name: 'To Do', category: 'new' };
const progress = { name: 'In Progress', category: 'indeterminate' };
const review = { name: 'In Review', category: 'indeterminate' };
const closed = { name: 'Done', category: 'done' };

test('site: aceita só o nome, o domínio ou a URL inteira', () => {
  assert.equal(jira.cleanSite('empresa'), 'https://empresa.atlassian.net');
  assert.equal(jira.cleanSite('Empresa.atlassian.net/'), 'https://empresa.atlassian.net');
  assert.equal(jira.cleanSite('https://empresa.atlassian.net/jira/software/projects'), 'https://empresa.atlassian.net');
  assert.equal(jira.cleanSite('not a site'), '');
  assert.equal(jira.cleanSite(''), '');
});

test('config do escritório: projeto em maiúsculas, JQL padrão, In Review não é gravado', () => {
  assert.deepEqual(jira.cleanOfficeJira({ project: 'abc', jql: '', doneStatus: 'in review' }), { project: 'ABC' });
  assert.deepEqual(jira.cleanOfficeJira({ project: '', jql: ' ' }), null);
  assert.deepEqual(jira.cleanOfficeJira({ project: 'ABC', doneStatus: 'Code Review' }), { project: 'ABC', doneStatus: 'Code Review' });
  assert.equal(jira.officeJql({ project: 'ABC' }), 'project = ABC AND assignee = currentUser() AND statusCategory != Done');
  assert.equal(jira.officeJql({ project: 'ABC', jql: 'key = ABC-1' }), 'key = ABC-1');
});

test('status do Jira -> coluna', () => {
  assert.equal(jira.columnFor(todo, null, 'In Review'), 'todo');
  assert.equal(jira.columnFor(progress, null, 'In Review'), 'me');
  assert.equal(jira.columnFor(progress, 'agent-1', 'In Review'), 'agent-1'); // o agente é só daqui
  assert.equal(jira.columnFor(progress, 'done', 'In Review'), 'me');
  assert.equal(jira.columnFor(review, 'agent-1', 'In Review'), 'done');
  assert.equal(jira.columnFor(closed, 'me', 'In Review'), 'done');
});

test('mover só pede transition quando o status não combina com a coluna', () => {
  assert.equal(jira.statusMatches(progress, 'agent-1', 'In Review'), true);
  assert.equal(jira.statusMatches(progress, 'me', 'In Review'), true);
  assert.equal(jira.statusMatches(progress, 'done', 'In Review'), false);
  assert.equal(jira.statusMatches(review, 'done', 'In Review'), true);
  assert.equal(jira.statusMatches(review, 'agent-1', 'In Review'), false);
  assert.equal(jira.statusMatches(todo, 'todo', 'In Review'), true);
});

test('escolhe a transition pela coluna; Done vai para In Review', () => {
  const list = [
    { id: 11, name: 'Back', to: { name: 'To Do', statusCategory: { key: 'new' } } },
    { id: 21, name: 'Review', to: { name: 'In Review', statusCategory: { key: 'indeterminate' } } },
    { id: 31, name: 'Start', to: { name: 'In Progress', statusCategory: { key: 'indeterminate' } } },
    { id: 41, name: 'Close', to: { name: 'Done', statusCategory: { key: 'done' } } },
  ];
  assert.equal(jira.pickTransition(list, 'done', 'In Review').id, '21');
  assert.equal(jira.pickTransition(list, 'todo', 'In Review').id, '11');
  assert.equal(jira.pickTransition(list, 'agent-1', 'In Review').id, '31');
  assert.equal(jira.pickTransition(list.slice(0, 1), 'done', 'In Review'), null);
});

test('descrição ADF vira Markdown', () => {
  const doc = {
    type: 'doc',
    content: [
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Passos' }] },
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'Abrir ' },
          { type: 'text', text: 'config', marks: [{ type: 'code' }] },
          { type: 'text', text: ' e ver ' },
          { type: 'text', text: 'docs', marks: [{ type: 'link', attrs: { href: 'https://x.dev' } }] },
        ],
      },
      {
        type: 'bulletList',
        content: [
          { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'um' }] }] },
          { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'dois', marks: [{ type: 'strong' }] }] }] },
        ],
      },
      { type: 'codeBlock', attrs: { language: 'js' }, content: [{ type: 'text', text: 'a()' }] },
    ],
  };
  assert.equal(jira.adfToMarkdown(doc), '## Passos\n\nAbrir `config` e ver [docs](https://x.dev)\n\n- um\n- **dois**\n\n```js\na()\n```');
  assert.equal(jira.adfToMarkdown(null), '');
});

test('issue da API -> card', () => {
  const issue = jira.summarizeIssue('https://e.atlassian.net', {
    id: '100',
    key: 'ABC-1',
    fields: { summary: ' Corrigir login ', status: { name: 'To Do', statusCategory: { key: 'new' } }, updated: '2026-11-24T10:00:00.000+0000' },
  });
  assert.deepEqual(issue, {
    id: '100',
    key: 'ABC-1',
    url: 'https://e.atlassian.net/browse/ABC-1',
    title: 'Corrigir login',
    details: '',
    status: { name: 'To Do', category: 'new' },
    updated: '2026-11-24T10:00:00.000+0000',
  });
});
