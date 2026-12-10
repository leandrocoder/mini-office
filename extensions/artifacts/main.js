// Artifacts extension, main part: the index of the offices' HTML pages (local files in each
// agent's artifacts folder, pages sent from the phone, and the ones published on claude.ai found
// in the agents' sessions), the open_page tool and the phone's Artifacts tab.
const fs = require('fs');
const path = require('path');
const { htmlFiles, createArtifactIndex } = require('./artifact-index');

const PHONE_MAX = 3 * 1024 * 1024; // the phone gets the whole page in one message

function activate(ctx) {
  const t = ctx.t;
  const indexFile = path.join(ctx.dataDir, 'index.json');

  // Older versions kept the index in the app's data folder: it moves here once.
  if (!ctx.storage.get('migrated')) {
    try {
      const old = ctx.legacy?.indexFile?.();
      if (old && fs.existsSync(old) && !fs.existsSync(indexFile)) {
        fs.mkdirSync(ctx.dataDir, { recursive: true });
        fs.renameSync(old, indexFile);
      }
    } catch (err) {
      ctx.log?.(`index migration: ${err.message}`);
    }
    ctx.storage.set('migrated', true);
  }

  const index = createArtifactIndex(indexFile);

  async function officeArtifacts(cwd) {
    const locals = [];
    const agents = ctx.agents.list();
    const known = new Set(agents.map((a) => a.id));
    // Each agent's artifacts folder, also of agents that left (their pages stay).
    let folders = [];
    try {
      folders = fs.readdirSync(ctx.agents.artifactsRoot(), { withFileTypes: true }).filter((e) => e.isDirectory());
    } catch {}
    for (const folder of folders) {
      const owner = known.has(folder.name) ? ctx.agents.get(folder.name) : null;
      for (const f of htmlFiles(path.join(ctx.agents.artifactsRoot(), folder.name))) locals.push({ ...f, agentId: folder.name, office: owner?.cwd });
    }
    // HTML pages sent from the phone are artifacts too.
    for (const a of agents) {
      for (const f of htmlFiles(ctx.agents.uploadsDir(a.id))) locals.push({ ...f, agentId: a.id, office: a.cwd });
    }
    const sessions = agents.flatMap((a) => ctx.agents.claudeSessionFiles(a.id).map((file) => ({ file, agentId: a.id, office: a.cwd })));
    await index.refresh({ locals, sessions });
    return index.list(cwd);
  }

  const isPhoneUpload = (agentId, file) => {
    const dir = ctx.agents.uploadsDir(agentId);
    return typeof file === 'string' && file.startsWith(dir + path.sep);
  };

  // Opens a page for the window: the file is served by the app (artifact://) and watched, so the
  // window reloads it when it changes.
  function openPage(agentId, cwd, input) {
    const file = ctx.pages.resolve(input, cwd);
    const url = ctx.pages.allow(file);
    ctx.pages.watch(agentId, file, () => ctx.send('pageChanged', { agentId }));
    try {
      index.noteOpened({ file, name: path.basename(file), agentId, office: cwd });
    } catch {}
    const page = { url, file, name: path.basename(file) };
    ctx.send('pageOpen', { agentId, page });
    return { file, page };
  }

  ctx.handle('list', async (cwd) => {
    try {
      return { items: await officeArtifacts(cwd) };
    } catch (err) {
      return { items: [], error: err.message };
    }
  });

  // The window opens a page from the list, in the name of an agent of the office.
  ctx.handle('open', (agentId, input) => {
    const agent = ctx.agents.get(agentId);
    if (!agent) return { error: 'agent not found' };
    try {
      return { page: openPage(agent.id, agent.cwd, input).page };
    } catch (err) {
      return { error: err.message };
    }
  });

  ctx.handle('close', (agentId) => ctx.pages.unwatch(agentId));

  ctx.handle('assign', (key, patch) => {
    const office = patch?.office;
    const agentId = patch?.agentId;
    if (agentId && !ctx.agents.get(agentId)) return { error: 'agent not found' };
    return { item: index.assign(key, { office, agentId }) };
  });

  ctx.handle('reveal', (key) => {
    const item = index.get(key);
    if (item?.kind === 'local' && fs.existsSync(item.file)) ctx.shell.reveal(item.file);
  });

  // The open page in the default browser.
  ctx.handle('openInBrowser', (url) => {
    try {
      const file = ctx.pages.fromUrl(url);
      if (file && /\.html?$/i.test(file)) ctx.shell.openPath(file);
    } catch {}
  });

  ctx.on('agentRemoved', ({ id }) => ctx.pages.unwatch(id));
  ctx.onDispose(() => {
    for (const a of ctx.agents.list()) ctx.pages.unwatch(a.id);
  });

  ctx.mcp.tool({
    name: 'open_page',
    description: (caller) =>
      `Open a local HTML file in the Artifacts panel in Mini Office, so the user can see it next to your session. Use it for small HTML pages you made to report on a task (a summary, a table, a chart). Save the pages you make in your artifacts folder, ${ctx.agents.artifactsDir(caller.id)}, never in a temp folder: the user finds them there later in the Artifacts panel. The panel reloads by itself when the file or the files next to it change, so you can keep updating it. Scripts and styles work, links to the web open in the browser. Relative paths are resolved from your project folder.`,
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Path of the .html file (absolute, relative to your project folder, or ~/...).' },
      },
      required: ['path'],
      additionalProperties: false,
    },
    run: (caller, { path: input }) => `Opened ${openPage(caller.id, caller.cwd, input).file} in the page panel.`,
  });

  // ---------- Phone ----------

  ctx.remote.handle('artifacts', async (cwd, known) => {
    if (!known) return null;
    const items = await officeArtifacts(cwd);
    return {
      items: items.map((a) => ({
        key: a.key,
        kind: a.kind,
        name: a.name,
        at: a.at || null,
        url: a.kind === 'online' ? a.url : null,
        agentId: a.agentId || null,
        agentName: ctx.agents.get(a.agentId)?.name || '',
        fromPhone: a.kind === 'local' && isPhoneUpload(a.agentId, a.file),
      })),
    };
  });

  // The HTML of a local artifact, for the phone to show. Only files the index knows.
  ctx.remote.handle('artifactHtml', async (key) => {
    const item = index.get(key);
    if (!item || item.kind !== 'local') return null;
    try {
      const st = await fs.promises.stat(item.file);
      if (st.size > PHONE_MAX) return { error: 'tooBig' };
      return { name: item.name, html: await fs.promises.readFile(item.file, 'utf8') };
    } catch {
      return { error: 'notFound' };
    }
  });

  // "New artifact" on the phone: the text of the request the app hands to the agent.
  ctx.remote.handle('artifactRequest', (agentId, kind, what) => {
    if (!ctx.agents.get(agentId)) return null;
    const how = kind === 'online' ? t('phoneOnline') : t('phoneLocal', { dir: ctx.agents.artifactsDir(agentId) });
    return { text: `${what}\n\n${how}` };
  });
}

module.exports = { activate };
