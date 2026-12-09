// Workflows extension, main process part: keeps the workflows of each office in the
// extension storage and runs them with ctx.shell.run and ctx.agents.ask.
const { cleanWorkflows, createRunner, resolveAgents } = require('./runner');

const KEY = 'workflows'; // storage: { [cwd]: [workflow] }

function activate(ctx) {
  const all = () => ctx.storage.get(KEY, {});
  const forOffice = (cwd) => all()[cwd] || [];

  const runner = createRunner({
    runShell: (cwd, command, opts) => ctx.shell.run(cwd, command, opts),
    askAgent: (agentId, prompt, opts) => ctx.agents.ask(agentId, prompt, opts),
    onChange: (state) => {
      ctx.send('state', state);
      if (state.state === 'running') return;
      const office = ctx.offices.get(state.cwd).name;
      ctx.notify(`${office}: ${state.name}`, ctx.t(`state.${state.state}`));
    },
  });

  ctx.handle('list', (cwd) => forOffice(cwd));

  ctx.handle('save', (cwd, list) => {
    const clean = cleanWorkflows(list, ctx.agents.list(cwd).map((a) => a.id));
    const data = all();
    if (clean.length) data[cwd] = clean;
    else delete data[cwd];
    ctx.storage.set(KEY, data);
    runner.forget(cwd, clean.map((w) => w.id));
    return clean;
  });

  // currentId: the agent it was started from (its page, or the open conversation). Only an
  // agent of this office counts.
  ctx.handle('run', (cwd, id, currentId) => {
    const saved = forOffice(cwd).find((w) => w.id === id);
    if (!saved) return { error: 'notFound' };
    if (runner.isRunning(cwd, id)) return { error: 'running' };
    const current = ctx.agents.list(cwd).some((a) => a.id === currentId) ? currentId : null;
    const { wf, error } = resolveAgents(saved, current);
    if (error) return { error };
    runner.run(cwd, wf).catch((err) => ctx.log('run failed', err));
    return { ok: true };
  });

  ctx.handle('cancel', (cwd, id) => runner.cancel(cwd, id));
  ctx.handle('runs', (cwd) => runner.list(cwd));

  // The office folder moved: its workflows go with it.
  ctx.on('officeRelinked', (from, to) => {
    const data = all();
    if (!data[from]) return;
    data[to] = [...(data[to] || []), ...data[from]];
    delete data[from];
    ctx.storage.set(KEY, data);
  });

  ctx.onDispose(() => runner.cancelAll());
}

module.exports = { activate };
