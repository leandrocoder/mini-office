const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  providerOf,
  cleanModel,
  switchProvider,
  codexArgs,
  normalizeCodexEvent,
  codexHomes,
  findCodexSession,
  codexModels,
} = require('../src/providers');

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mini-office-providers-'));

test('agents without a provider are Claude agents', () => {
  assert.strictEqual(providerOf({}), 'claude');
  assert.strictEqual(providerOf({ provider: 'codex' }), 'codex');
  assert.strictEqual(providerOf({ provider: 'other' }), 'claude');
});

test('models are checked against each provider', () => {
  assert.strictEqual(cleanModel('claude', 'opus'), 'opus');
  assert.strictEqual(cleanModel('claude', 'gpt-6.1-sol'), '');
  assert.strictEqual(cleanModel('codex', 'gpt-6.1-sol'), 'gpt-6.1-sol');
  assert.strictEqual(cleanModel('codex', 'x"; rm -rf /'), '');
  assert.strictEqual(cleanModel('codex', undefined), '');
});

test('switching parks the conversation and switching back restores it', () => {
  const agent = { sessionId: 'claude-session', sessionAt: 'then', snapshotPrompt: 'persona', model: 'opus', effort: 'max' };

  switchProvider(agent, 'codex');
  assert.strictEqual(agent.provider, 'codex');
  assert.strictEqual(agent.sessionId, null);
  assert.strictEqual(agent.model, undefined);

  agent.sessionId = 'codex-session';
  agent.model = 'gpt-6.1-sol';
  switchProvider(agent, 'claude');
  assert.strictEqual(agent.sessionId, 'claude-session');
  assert.strictEqual(agent.snapshotPrompt, 'persona');
  assert.strictEqual(agent.model, 'opus');
  assert.strictEqual(agent.effort, 'max');
  assert.strictEqual(agent.parked.codex.sessionId, 'codex-session');
  assert.strictEqual(agent.parked.claude, undefined);
});

test('switching to the same provider changes nothing', () => {
  const agent = { provider: 'codex', sessionId: 'a' };
  switchProvider(agent, 'codex');
  assert.deepStrictEqual(agent, { provider: 'codex', sessionId: 'a' });
});

test('codex args start or resume a session with the agent settings', () => {
  const fresh = codexArgs({ model: 'gpt-6.1-sol', effort: 'high', persona: 'Say "hi"\nthere', mcpUrl: 'http://x/mcp' });
  assert.deepStrictEqual(fresh.slice(0, 3), ['--no-daemon', '-m', 'gpt-6.1-sol']);
  assert.ok(fresh.includes('model_reasoning_effort="high"'));
  assert.ok(fresh.includes('developer_instructions="Say \\"hi\\"\\nthere"'));
  assert.ok(fresh.includes('mcp_servers.mini-office.url="http://x/mcp"'));
  assert.ok(fresh.some((a) => a.startsWith('hooks.PreToolUse=[{matcher="*",hooks=')));

  const resumed = codexArgs({ persona: 'p', resumeId: 'abc' });
  assert.deepStrictEqual(resumed.slice(0, 3), ['--no-daemon', 'resume', 'abc']);
  assert.ok(!resumed.includes('-m'));
  assert.ok(!resumed.some((a) => a.startsWith('hooks.') || a.startsWith('mcp_servers.')));
});

test('the hook command stays the same so codex only asks to trust it once', () => {
  const hooksOf = (mcpUrl) => codexArgs({ mcpUrl }).filter((a) => a.startsWith('hooks.'));
  assert.deepStrictEqual(hooksOf('http://127.0.0.1:1/a'), hooksOf('http://127.0.0.1:2/b'));
  assert.ok(hooksOf('http://x')[0].includes('$MINI_OFFICE_HOOK_URL'));
});

test('codex events become the events the app already handles', () => {
  const approval = normalizeCodexEvent({ hook_event_name: 'PermissionRequest', tool_name: 'Bash' });
  assert.strictEqual(approval.hook_event_name, 'Notification');
  assert.match(approval.message, /permission/);
  assert.strictEqual(normalizeCodexEvent({ hook_event_name: 'PostToolUse' }).hook_event_name, 'PreToolUse');
  assert.strictEqual(normalizeCodexEvent({ hook_event_name: 'Interrupt' }).hook_event_name, 'Stop');
  assert.strictEqual(normalizeCodexEvent({ hook_event_name: 'Stop' }).hook_event_name, 'Stop');
});

test('finds codex installs, sessions and models', () => {
  const home = tempDir();
  const main = path.join(home, '.codex');
  const other = path.join(home, '.codex-work');
  const custom = path.join(home, 'custom');
  fs.mkdirSync(path.join(main, 'sessions/2026/11/07'), { recursive: true });
  fs.mkdirSync(path.join(other, 'sessions/2026/11/06'), { recursive: true });
  fs.mkdirSync(path.join(home, '.codexfoo'));
  const file = path.join(other, 'sessions/2026/11/06/rollout-2026-11-06T10-00-00-abc-123.jsonl');
  fs.writeFileSync(file, '');
  fs.writeFileSync(
    path.join(main, 'models_cache.json'),
    JSON.stringify({ models: [{ slug: 'gpt-a', visibility: 'list' }, { slug: 'gpt-hidden', visibility: 'hide' }] }),
  );
  fs.writeFileSync(path.join(other, 'models_cache.json'), 'not json');

  const homes = codexHomes(home, { CODEX_HOME: custom });
  assert.deepStrictEqual([...homes].sort(), [main, other, custom].sort());
  assert.strictEqual(findCodexSession(homes, 'abc-123'), file);
  assert.strictEqual(findCodexSession(homes, 'missing'), null);
  assert.deepStrictEqual(codexModels(homes), ['gpt-a']);
});

test('outra CLI: preenche o comando e tira opções vazias', () => {
  const { customCommand } = require('../src/providers');
  const quote = (v) => `'${v}'`;
  assert.equal(customCommand('gemini -m {model}', { model: 'gemini-3-pro', quote }), "gemini -m 'gemini-3-pro'");
  assert.equal(customCommand('gemini -m {model}', { model: '', quote }), 'gemini');
  assert.equal(
    customCommand('aider --model={model} --read {persona_file}', { model: '', personaFile: '/p/x.md', quote }),
    "aider --read '/p/x.md'",
  );
  assert.equal(customCommand('amp', { quote }), 'amp');
});
