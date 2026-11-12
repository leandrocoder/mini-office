const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const tr = require('../src/tool-rules');

test('limpa as regras: uma por linha, sem vazias, comentários nem repetidas', () => {
  assert.deepEqual(tr.cleanRules('WebFetch\n\n  Bash  \n# comentário\nWebFetch\nRead(~/.ssh/**)\nRead(**/.env.*)'), [
    'WebFetch',
    'Bash',
    'Read(~/.ssh/**)',
    'Read(**/.env.*)',
  ]);
  assert.deepEqual(tr.cleanRules(['mcp__mini-office__add_task', 'x'.repeat(301)]), ['mcp__mini-office__add_task']);
});

test('valem para todos ou só para os marcados; agente novo fica livre', () => {
  const all = tr.cleanToolRules({ rules: 'WebFetch', agents: null }, ['a', 'b']);
  assert.deepEqual(tr.rulesFor(all, 'b'), ['WebFetch']);
  const some = tr.cleanToolRules({ rules: ['WebFetch', 'Bash'], agents: ['nena', 'ghost'] }, ['nena', 'nathalia']);
  assert.deepEqual(some, { rules: ['WebFetch', 'Bash'], agents: ['nena'] });
  assert.deepEqual(tr.rulesFor(some, 'nena'), ['WebFetch', 'Bash']);
  assert.deepEqual(tr.rulesFor(some, 'nathalia'), []);
  assert.deepEqual(tr.rulesFor(some, 'novo'), []);
  assert.equal(tr.cleanToolRules({ rules: '' }, []), null);
  assert.deepEqual(tr.withoutAgent(some, 'nena').agents, []);
});

test('importa do settings.json da pasta e tira só essas regras de lá', () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'mo-rules-'));
  fs.mkdirSync(path.join(cwd, '.claude'));
  const file = path.join(cwd, '.claude', 'settings.json');
  fs.writeFileSync(
    file,
    JSON.stringify({ enabledMcpjsonServers: ['whatsapp'], permissions: { allow: ['mcp__whatsapp'], deny: ['Bash', 'WebFetch', 'Read(~/.ssh/**)'] } }, null, 2) + '\n',
  );
  assert.deepEqual(tr.projectDeny(cwd), ['Bash', 'WebFetch', 'Read(~/.ssh/**)']);
  assert.deepEqual(tr.removeFromProject(cwd, ['Bash', 'WebFetch']), { removed: 2 });
  const after = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(after, { enabledMcpjsonServers: ['whatsapp'], permissions: { allow: ['mcp__whatsapp'], deny: ['Read(~/.ssh/**)'] } });
  assert.ok(fs.readFileSync(file, 'utf8').endsWith('\n'));
  assert.deepEqual(tr.removeFromProject(cwd, ['Read(~/.ssh/**)']), { removed: 1 });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).permissions, { allow: ['mcp__whatsapp'] });
  assert.deepEqual(tr.removeFromProject(cwd, ['Nope']), { removed: 0 });
  assert.deepEqual(tr.projectDeny(path.join(cwd, 'missing')), []);
});
