const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { listServers, cleanAccess, deniedFor, blockSettings, withoutAgent } = require('../src/mcp-access');

test('lista os servidores da pasta, do perfil para a pasta e do usuário', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mo-mcp-'));
  const cwd = path.join(dir, 'proj');
  fs.mkdirSync(cwd);
  fs.writeFileSync(path.join(cwd, '.mcp.json'), JSON.stringify({ mcpServers: { whatsapp: {}, gmail: {} } }));
  const a = path.join(dir, 'a.json');
  const b = path.join(dir, 'b.json');
  fs.writeFileSync(a, JSON.stringify({ mcpServers: { jira: {}, gmail: {} }, projects: { [cwd]: { mcpServers: { notes: {} } } } }));
  fs.writeFileSync(b, '{ broken');
  assert.deepEqual(listServers(cwd, [a, b, path.join(dir, 'missing.json')]), [
    { name: 'gmail', scope: 'project' },
    { name: 'jira', scope: 'user' },
    { name: 'notes', scope: 'local' },
    { name: 'whatsapp', scope: 'project' },
  ]);
});

test('só quem está na lista usa o servidor restrito; agente novo fica de fora', () => {
  const access = cleanAccess({ whatsapp: ['nena', 'nena', 'ghost'], 'bad name!': ['nena'], gmail: 'x' }, ['nena', 'bob']);
  assert.deepEqual(access, { whatsapp: ['nena'] });
  assert.deepEqual(deniedFor(access, 'nena'), []);
  assert.deepEqual(deniedFor(access, 'bob'), ['whatsapp']);
  assert.deepEqual(deniedFor(access, 'new-agent'), ['whatsapp']);
  assert.deepEqual(deniedFor({}, 'bob'), []);
});

test('bloqueio vai como deny e servidor desligado', () => {
  assert.deepEqual(blockSettings([]), {});
  assert.deepEqual(blockSettings(['gmail', 'whatsapp']), {
    deny: ['mcp__gmail', 'mcp__whatsapp'],
    disabledMcpjsonServers: ['gmail', 'whatsapp'],
  });
});

test('agente demitido sai das listas', () => {
  assert.deepEqual(withoutAgent({ whatsapp: ['nena', 'bob'] }, 'bob'), { whatsapp: ['nena'] });
});
