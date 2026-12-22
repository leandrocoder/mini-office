const { contextBridge, ipcRenderer, webUtils } = require('electron');

// Estado da interface, gravado em data/ui.json pelo processo principal. Lido uma vez e
// guardado aqui, para a leitura ser síncrona como era no localStorage.
const LEGACY_PREFIX = 'mini-office:';
// Só o que o app ainda usa; o resto do localStorage é de versões antigas.
const LEGACY_KEYS = ['clock', 'chime', 'hub-tab', 'lastActive', 'sidebar-hidden', 'map-width', 'hub-width'];
let uiCache = null;

function importLocalStorage() {
  const values = {};
  const keys = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key.startsWith(LEGACY_PREFIX)) continue;
      const raw = localStorage.getItem(key);
      keys.push(key);
      const name = key.slice(LEGACY_PREFIX.length);
      if (!LEGACY_KEYS.includes(name) || raw === '') continue;
      let value = raw;
      try {
        value = JSON.parse(raw);
      } catch {}
      values[name] = value;
    }
  } catch {
    return null;
  }
  const state = ipcRenderer.sendSync('ui:import', values);
  for (const key of keys) localStorage.removeItem(key);
  return state;
}

function uiAll() {
  if (uiCache) return uiCache;
  uiCache = ipcRenderer.sendSync('ui:load') || {};
  if (!uiCache.importedLocalStorage) uiCache = importLocalStorage() || uiCache;
  return uiCache;
}

// <html class="platform-darwin|linux|win32">: the CSS uses it for the window chrome
// (traffic lights on the left on Mac, window buttons on the right elsewhere).
function markPlatform() {
  document.documentElement?.classList.add(`platform-${process.platform}`);
}
if (document.documentElement) markPlatform();
else window.addEventListener('DOMContentLoaded', markPlatform, { once: true });

// Another window changed something that is the same for all of them (the chime, for example).
ipcRenderer.on('ui:changed', (_e, key, value) => {
  const all = uiAll();
  if (value === null || value === undefined) delete all[key];
  else all[key] = value;
});

contextBridge.exposeInMainWorld('api', {
  // Another window of the app; cwd: the office it opens on.
  newWindow: (cwd) => ipcRenderer.send('window:new', cwd || null),
  // The interface is up: the main process may send it work (start an agent, open a conversation).
  ready: () => ipcRenderer.send('window:ready'),
  claimSessions: (active, office) => ipcRenderer.invoke('sessions:claim', active || null, office || null),
  attachAgent: (id) => ipcRenderer.invoke('agents:attach', id),
  // What the other windows do: changed data, agents started, and the conversations they show.
  onStateChanged: (cb) => ipcRenderer.on('state:changed', () => cb()),
  onStarted: (cb) => ipcRenderer.on('agent:started', (_e, id) => cb(id)),
  onSize: (cb) => ipcRenderer.on('pty:size', (_e, id, cols, rows) => cb(id, cols, rows)),
  onViewing: (cb) => ipcRenderer.on('windows:viewing', (_e, ids) => cb(ids)),
  ui: {
    get: (key) => uiAll()[key] ?? null,
    set: (key, value) => {
      const all = uiAll();
      if (value === null || value === undefined) delete all[key];
      else all[key] = value;
      ipcRenderer.send('ui:set', key, value ?? null);
    },
  },
  theme: {
    get: () => ipcRenderer.sendSync('theme:get'),
    set: (id) => ipcRenderer.invoke('theme:set', id),
    onChange: (cb) => ipcRenderer.on('theme:changed', (_e, state) => cb(state)),
  },
  getI18n: () => ipcRenderer.invoke('i18n:get'),
  onI18n: (cb) => ipcRenderer.on('i18n:changed', (_e, bundle) => cb(bundle)),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (patch) => ipcRenderer.invoke('settings:set', patch),
  resetSettings: () => ipcRenderer.invoke('settings:reset'),
  revealSettings: () => ipcRenderer.send('settings:reveal'),
  getPermissions: () => ipcRenderer.invoke('permissions:list'),
  openPermission: (id) => ipcRenderer.invoke('permissions:open', id),
  getAbout: () => ipcRenderer.invoke('app:about'),
  getUpdates: () => ipcRenderer.invoke('updates:get'),
  checkUpdates: () => ipcRenderer.invoke('updates:check'),
  installUpdate: () => ipcRenderer.invoke('updates:install'),
  onUpdates: (cb) => ipcRenderer.on('updates:changed', (_e, state) => cb(state)),
  getMe: () => ipcRenderer.invoke('me:get'),
  updateMe: (patch) => ipcRenderer.invoke('me:update', patch),
  getUsage: () => ipcRenderer.invoke('usage:get'),
  onUsage: (cb) => ipcRenderer.on('usage:changed', (_e, state) => cb(state)),
  setUsageLabel: (account, label) => ipcRenderer.invoke('usage:label', account, label),
  setUsageColor: (account, color) => ipcRenderer.invoke('usage:color', account, color),
  gitInfo: (dir) => ipcRenderer.invoke('git:info', dir),
  gitRepos: (dir) => ipcRenderer.invoke('git:repos', dir),
  workRepo: (id) => ipcRenderer.invoke('git:repo', id),
  onRepo: (cb) => ipcRenderer.on('agent:repo', (_e, id, root) => cb(id, root)),
  pickFolder: (defaultPath, title) => ipcRenderer.invoke('dialog:pickFolder', defaultPath, title),

  listAgents: () => ipcRenderer.invoke('agents:list'),
  listOffices: () => ipcRenderer.invoke('offices:list'),
  missingFolders: () => ipcRenderer.invoke('folders:missing'),
  relinkOffice: (from, to) => ipcRenderer.invoke('offices:relink', from, to),
  onMissingFolders: (cb) => ipcRenderer.on('folders:missing', (_e, folders) => cb(folders)),
  updateOffice: (cwd, patch) => ipcRenderer.invoke('offices:update', cwd, patch),
  siteIcon: (url) => ipcRenderer.invoke('offices:siteIcon', url),
  reorderOffices: (cwds) => ipcRenderer.invoke('offices:reorder', cwds),
  reorderAgents: (ids) => ipcRenderer.invoke('agents:reorder', ids),
  codexModels: () => ipcRenderer.invoke('agents:codexModels'),
  createAgent: (def) => ipcRenderer.invoke('agents:create', def),
  updateAgent: (id, patch) => ipcRenderer.invoke('agents:update', id, patch),
  deleteAgent: (id) => ipcRenderer.invoke('agents:delete', id),
  createNote: (cwd, text) => ipcRenderer.invoke('notes:create', cwd, text),
  updateNote: (cwd, id, text) => ipcRenderer.invoke('notes:update', cwd, id, text),
  setNoteAuthor: (cwd, id, author) => ipcRenderer.invoke('notes:setAuthor', cwd, id, author),
  deleteNote: (cwd, id) => ipcRenderer.invoke('notes:delete', cwd, id),
  onTaskChanged: (cb) => ipcRenderer.on('agent:task', (_e, id, task) => cb(id, task)),
  onSummaryChanged: (cb) => ipcRenderer.on('agent:summary', (_e, id, summary) => cb(id, summary)),
  listMemory: (cwd) => ipcRenderer.invoke('memory:list', cwd),
  watchMemory: (cwd) => ipcRenderer.invoke('memory:watch', cwd),
  onMemoryChanged: (cb) => ipcRenderer.on('memory:changed', (_e, cwd) => cb(cwd)),
  onNotesChanged: (cb) => ipcRenderer.on('notes:changed', (_e, target, text) => cb(target, text)),
  startAgent: (id, cols, rows, resume) => ipcRenderer.invoke('agents:start', id, cols, rows, resume),
  waitReady: (id, ms) => ipcRenderer.invoke('agents:waitReady', id, ms),
  lastSession: (id) => ipcRenderer.invoke('agents:lastSession', id),
  agentUsage: (id) => ipcRenderer.invoke('agents:usage', id),
  searchHistory: (query) => ipcRenderer.invoke('search:history', query),
  mcpServers: (cwd) => ipcRenderer.invoke('mcp:servers', cwd),
  projectDenyRules: (cwd) => ipcRenderer.invoke('rules:project', cwd),
  runAgentApp: (id) => ipcRenderer.invoke('agents:run', id),
  stopAgent: (id) => ipcRenderer.invoke('agents:stop', id),
  recentTasks: (id) => ipcRenderer.invoke('agents:tasks', id),
  onActivity: (cb) => ipcRenderer.on('agent:activity', (_e, id, act) => cb(id, act)),
  onAttention: (cb) => ipcRenderer.on('agent:attention', (_e, id, kind, loud) => cb(id, kind, loud)),
  onBackground: (cb) => ipcRenderer.on('agent:background', (_e, id, tasks) => cb(id, tasks)),
  onAgentAdded: (cb) => ipcRenderer.on('agent:added', (_e, def) => cb(def)),
  onAgentUpdated: (cb) => ipcRenderer.on('agent:updated', (_e, def, needsRestart) => cb(def, needsRestart)),
  onAutoStart: (cb) => ipcRenderer.on('agent:autostart', (_e, id, opts) => cb(id, opts || {})),
  onFocusAgent: (cb) => ipcRenderer.on('agent:focus', (_e, id) => cb(id)),
  setViewing: (id) => ipcRenderer.send('agents:viewing', id),
  restartAgent: (id, cols, rows) => ipcRenderer.invoke('agents:restart', id, cols, rows),
  clearAgent: (id, interrupt) => ipcRenderer.invoke('agents:clear', id, !!interrupt),

  write: (id, data) => ipcRenderer.send('pty:write', id, data),
  resize: (id, cols, rows) => ipcRenderer.send('pty:resize', id, cols, rows),
  onData: (cb) => ipcRenderer.on('pty:data', (_e, id, data, version) => cb(id, data, version)),
  onExit: (cb) => ipcRenderer.on('pty:exit', (_e, id, code) => cb(id, code)),

  openExternal: (url) => ipcRenderer.send('open:external', url),

  getChanges: (id, root) => ipcRenderer.invoke('changes:get', id, root || null),
  runChanges: (id, action, arg, root) => ipcRenderer.invoke('changes:run', id, action, arg, root || null),
  listCheckpoints: (id) => ipcRenderer.invoke('checkpoints:list', id),
  restoreCheckpoint: (id, checkpointId) => ipcRenderer.invoke('checkpoints:restore', id, checkpointId),


  extensions: {
    list: () => ipcRenderer.invoke('ext:list'),
    strings: (id) => ipcRenderer.invoke('ext:strings', id),
    readme: (id) => ipcRenderer.invoke('ext:readme', id),
    invoke: (id, channel, args) => ipcRenderer.invoke('ext:invoke', id, channel, args),
    call: (id, name, args) => ipcRenderer.invoke('ext:call', id, name, args),
    setEnabled: (id, on) => ipcRenderer.invoke('ext:setEnabled', id, on),
    setOption: (id, place, on) => ipcRenderer.invoke('ext:setOption', id, place, on),
    setBar: (id, bar) => ipcRenderer.invoke('ext:setBar', id, bar),
    setProjects: (id, projects) => ipcRenderer.invoke('ext:setProjects', id, projects),
    reload: (id) => ipcRenderer.invoke('ext:reload', id),
    install: () => ipcRenderer.invoke('ext:install'),
    status: () => ipcRenderer.invoke('ext:status'),
    repoPreview: (input, branch) => ipcRenderer.invoke('ext:repoPreview', input, branch || ''),
    repoInstall: (input, subdirs, branch) => ipcRenderer.invoke('ext:repoInstall', input, subdirs, branch || ''),
    branches: (id) => ipcRenderer.invoke('ext:branches', id),
    switchBranch: (id, branch) => ipcRenderer.invoke('ext:switchBranch', id, branch || ''),
    update: (id) => ipcRenderer.invoke('ext:update', id),
    installRecommended: (id) => ipcRenderer.invoke('ext:installRecommended', id),
    checkUpdates: () => ipcRenderer.invoke('ext:checkUpdates'),
    uninstall: (id) => ipcRenderer.invoke('ext:uninstall', id),
    reveal: (id) => ipcRenderer.send('ext:reveal', id || null),
    onEvent: (cb) => ipcRenderer.on('ext:event', (_e, id, channel, payload) => cb(id, channel, payload)),
    onChanged: (cb) => ipcRenderer.on('ext:changed', () => cb()),
  },
  answerApproval: (id, allow) => ipcRenderer.invoke('agents:answer', id, allow),
  pendingTool: (id) => ipcRenderer.invoke('agents:pendingTool', id),
  stuckAgents: () => ipcRenderer.invoke('agents:stuck'),
  onStuck: (cb) => ipcRenderer.on('agent:stuck', (_e, id, kind) => cb(id, kind)),
  onShiftEnded: (cb) => ipcRenderer.on('agent:shiftEnded', (_e, id, reason) => cb(id, reason)),
  setQuiet: (minutes) => ipcRenderer.invoke('alerts:quiet', minutes),
  onQuiet: (cb) => ipcRenderer.on('alerts:quiet', (_e, until) => cb(until)),
  quietUntil: () => ipcRenderer.invoke('alerts:quietUntil'),

  // Caminho real de um arquivo solto na janela (drag & drop). In a browser the file is sent to the
  // agent's computer first, so it is a promise there (src/renderer/remote-shim.js).
  pathForFile: (file, agentId) => webUtils.getPathForFile(file, agentId),
});
