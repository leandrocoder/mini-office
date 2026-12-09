const test = require('node:test');
const assert = require('node:assert');
const { cleanWorkflows, createRunner, fillPrompt, resolveAgents, workflowAgents } = require('../extensions/workflows/runner');

test('cleanWorkflows drops empty steps, unknown agents and empty workflows', () => {
  const list = cleanWorkflows(
    [
      { id: 'a', name: ' Deploy ', steps: [{ type: 'shell', command: ' npm test ' }, { type: 'shell', command: '  ' }, { type: 'claude', agentId: 'ghost', prompt: 'x' }] },
      { id: 'b', name: 'Empty', steps: [{ type: 'shell', command: '' }] },
      { name: '', steps: [{ type: 'claude', agentId: 'ana', prompt: 'review' }, { type: 'rm', command: 'x' }] },
    ],
    ['ana'],
  );
  assert.equal(list.length, 2);
  assert.deepEqual(list[0], { id: 'a', name: 'Deploy', agent: '@current', steps: [{ type: 'shell', command: 'npm test' }] });
  assert.match(list[1].id, /^[0-9a-f]{12}$/);
  assert.equal(list[1].name, 'Workflow 2');
  assert.deepEqual(list[1].steps, [{ type: 'claude', agentId: 'ana', prompt: 'review' }]);
});

test('cleanWorkflows gives repeated ids a new one', () => {
  const step = [{ type: 'shell', command: 'ls' }];
  const list = cleanWorkflows([{ id: 'x', steps: step }, { id: 'x', steps: step }]);
  assert.equal(list[0].id, 'x');
  assert.notEqual(list[1].id, 'x');
});

test('fillPrompt puts the previous output in place of {{output}}', () => {
  assert.equal(fillPrompt('Fix: {{output}}', ' 2 failing \n'), 'Fix: 2 failing');
  assert.equal(fillPrompt('No marker', 'x'), 'No marker');
});

test('runner runs steps in order and passes the output on', async () => {
  const calls = [];
  const states = [];
  const runner = createRunner({
    runShell: async (cwd, command, { env }) => {
      calls.push(['shell', cwd, command, env.MINI_OFFICE_OUTPUT]);
      return { code: 0, output: 'tests: 2 failing' };
    },
    askAgent: async (agentId, prompt) => {
      calls.push(['claude', agentId, prompt]);
      return { output: 'fixed' };
    },
    onChange: (s) => states.push(s.state),
  });
  const wf = { id: 'w', name: 'W', steps: [{ type: 'shell', command: 'npm test' }, { type: 'claude', agentId: 'ana', prompt: 'Fix: {{output}}' }, { type: 'shell', command: 'git status' }] };
  const res = await runner.run('/p', wf);
  assert.equal(res.state, 'done');
  assert.deepEqual(calls, [
    ['shell', '/p', 'npm test', ''],
    ['claude', 'ana', 'Fix: tests: 2 failing'],
    ['shell', '/p', 'git status', 'fixed'],
  ]);
  assert.equal(states.at(-1), 'done');
  const [last] = runner.list('/p');
  assert.deepEqual(last.steps.map((s) => s.state), ['done', 'done', 'done']);
});

test('a failing step stops the workflow and skips the rest', async () => {
  const runner = createRunner({
    runShell: async (cwd, command) => ({ code: command === 'bad' ? 2 : 0, output: command }),
    askAgent: async () => assert.fail('should not run'),
  });
  const res = await runner.run('/p', { id: 'w', name: 'W', steps: [{ type: 'shell', command: 'bad' }, { type: 'claude', agentId: 'a', prompt: 'x' }] });
  assert.equal(res.state, 'failed');
  const [state] = runner.list('/p');
  assert.equal(state.steps[0].code, 2);
  assert.deepEqual(state.steps.map((s) => s.state), ['failed', 'skipped']);
});

test('an agent error fails the step', async () => {
  const runner = createRunner({
    runShell: async () => ({ code: 0, output: '' }),
    askAgent: async () => ({ error: 'waiting', output: 'Ana is waiting' }),
  });
  const res = await runner.run('/p', { id: 'w', name: 'W', steps: [{ type: 'claude', agentId: 'a', prompt: 'x' }] });
  assert.equal(res.state, 'failed');
  assert.equal(runner.list('/p')[0].steps[0].output, 'Ana is waiting');
});

test('cancel stops the running step and refuses a second run meanwhile', async () => {
  const runner = createRunner({
    runShell: (cwd, command, { signal }) =>
      new Promise((resolve) => signal.addEventListener('abort', () => resolve({ code: 143, output: 'killed' }))),
    askAgent: async () => ({ output: '' }),
  });
  const wf = { id: 'w', name: 'W', steps: [{ type: 'shell', command: 'sleep 100' }, { type: 'shell', command: 'echo' }] };
  const running = runner.run('/p', wf);
  assert.equal(runner.isRunning('/p', 'w'), true);
  assert.deepEqual(await runner.run('/p', wf), { error: 'running' });
  assert.equal(runner.cancel('/p', 'w'), true);
  assert.deepEqual(await running, { state: 'cancelled' });
  assert.deepEqual(runner.list('/p')[0].steps.map((s) => s.state), ['cancelled', 'skipped']);
  assert.equal(runner.cancel('/p', 'w'), false);
});

test('forget drops the last run of deleted workflows', async () => {
  const runner = createRunner({ runShell: async () => ({ code: 0, output: '' }), askAgent: async () => ({}) });
  await runner.run('/p', { id: 'a', name: 'A', steps: [{ type: 'shell', command: 'x' }] });
  await runner.run('/p', { id: 'b', name: 'B', steps: [{ type: 'shell', command: 'x' }] });
  runner.forget('/p', ['b']);
  assert.deepEqual(runner.list('/p').map((s) => s.id), ['b']);
});

test('cleanWorkflows keeps the workflow agent and @workflow steps', () => {
  const [wf, other] = cleanWorkflows(
    [
      { agent: 'ana', steps: [{ type: 'claude', prompt: 'a' }, { type: 'claude', agentId: 'bia', prompt: 'b' }] },
      { agent: 'ghost', steps: [{ type: 'claude', agentId: '@workflow', prompt: 'c' }] },
    ],
    ['ana', 'bia'],
  );
  assert.equal(wf.agent, 'ana');
  assert.deepEqual(wf.steps.map((s) => s.agentId), ['@workflow', 'bia']);
  assert.equal(other.agent, '@current'); // unknown agent falls back to current
});

test('resolveAgents fills current and workflow agents', () => {
  const wf = { id: 'w', name: 'W', agent: '@current', steps: [{ type: 'shell', command: 'x' }, { type: 'claude', agentId: '@workflow', prompt: 'p' }, { type: 'claude', agentId: 'bia', prompt: 'q' }] };
  const { wf: run } = resolveAgents(wf, 'ana');
  assert.equal(run.runAs, 'ana');
  assert.deepEqual(run.steps.map((s) => s.agentId), [undefined, 'ana', 'bia']);
  assert.deepEqual(resolveAgents(wf, null), { error: 'noCurrent' });
  // A fixed agent ignores where it was started from; shell-only needs nobody.
  assert.equal(resolveAgents({ ...wf, agent: 'bia' }, null).wf.steps[1].agentId, 'bia');
  assert.ok(resolveAgents({ id: 's', name: 'S', agent: '@current', steps: [{ type: 'shell', command: 'x' }] }, null).wf);
  assert.deepEqual(workflowAgents(wf), ['@current', 'bia']);
  assert.deepEqual(workflowAgents({ ...wf, agent: 'bia' }), ['bia']);
});
