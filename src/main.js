const { app, BrowserWindow, Menu, ipcMain: electronIpc, screen, dialog, shell, Notification, powerSaveBlocker, protocol, net, nativeTheme, safeStorage, systemPreferences } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');

// Teste de abertura do build (scripts/package.js): roda num perfil temporário, abre a janela
// e a janela invisível do celular, confere se carregaram sem erro e sai.
const SMOKE = process.env.MINI_OFFICE_SMOKE || '';
if (SMOKE) app.setPath('userData', SMOKE);

// Only one Mini Office per profile (the lock follows userData, so the smoke test still runs
// next to the installed app). A second launch brings the open window to the front and quits.
if (!app.requestSingleInstanceLock()) process.exit(0);
const crypto = require('crypto');
const http = require('http');
const pty = require('node-pty');
const { execFile, execFileSync, spawn } = require('child_process');
const { describeHook, describePrompt, recentTasks, recentChat } = require('./activity');
const background = require('./background');
const mcp = require('./mcp');
const { openStore } = require('./store');
const { prepareDataDir } = require('./data-dir');
const providers = require('./providers');
const roles = require('./roles');
const { MODELS, EFFORTS, PROVIDERS, providerOf } = providers;
const workdir = require('./workdir');
const memory = require('./memory');
const usage = require('./usage');
const usageProbe = require('./usage-probe');
const i18n = require('./i18n');
const platform = require('./platform');
const screens = require('./screens');
const Themes = require('./renderer/themes');
const { createRemoteWindows, createFiles, listFolder, makeFolder } = require('./remote-window');
const { OWN_KEYS, placeOf, savedWindows, isTerminalReply, createRestore } = require('./windows');
const worktrees = require('./worktrees');
const tokens = require('./tokens');
const checkpoints = require('./checkpoints');
const search = require('./search');
const mcpAccess = require('./mcp-access');
const toolRules = require('./tool-rules');
const { createRuns, lastAssistantText, clip } = require('./runs');
const { createIdle } = require('./idle');
const { createExtensionHost } = require('./extensions');
const { createExtensionSources, OFFICIAL_REPO } = require('./extension-sources');
const { ensureDeps } = require('./extension-deps');
const { fetchSiteIcon, cleanIcon } = require('./site-icon');
const { keysTo } = require('./menu');
const { createPermissions } = require('./permissions');
const { createRemoteApi } = require('./remote-api');
const { createUploads } = require('./uploads');
const { createUpdateChecker } = require('./updates');
const pages = require('./pages');

// O protocolo das páginas locais precisa ser registrado antes do app ficar pronto.
pages.registerScheme(protocol);
// Files of the extensions (renderer.js, style.css...) reach the window by mo-ext://<id>/<file>.
// corsEnabled: the window's scripts can also fetch() and import() them.
const EXT_SCHEME = 'mo-ext';
protocol.registerSchemesAsPrivileged([{ scheme: EXT_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]);
const { t } = i18n;

// The channels of the windows. They are also kept here, for the windows that are not in Electron:
// the ones the Remote extension opens in a browser (src/remote-window.js).
const ipcHandlers = new Map();
const ipcListeners = new Map();
const ipcMain = {
  handle(channel, fn) {
    ipcHandlers.set(channel, fn);
    electronIpc.handle(channel, fn);
  },
  on(channel, fn) {
    ipcListeners.set(channel, fn);
    electronIpc.on(channel, fn);
  },
};

let settings = null; // carregado no app.whenReady (precisa do userData)
let dataDir = null; // <userData>/data: tudo que o app grava (ver data-dir.js)
const running = new Map(); // agentId -> pty
const idle = createIdle(); // since when each working agent has nothing going on
let agents = []; // definições persistidas
let offices = {}; // cwd -> { name, description, icon... }: cada pasta é um escritório
let officeOrder = []; // ordem dos escritórios na lista (cwds)
let me = {}; // a pessoa que usa o app: { name, appearance }; vale para todos os escritórios
// Notes from before the Notes extension: kept as they are on disk until the extension copies
// them to its own folder (ctx.legacy), then emptied. The app doesnt use them otherwise.
let projectNotes = {};
// Boards from before the Tasks extension: kept as they are on disk until the extension copies
// them to its own folder (ctx.legacy), then emptied. The app doesnt use them otherwise.
let boards = {};
let store = null;
const windows = new Map(); // webContents id -> { id, win, ui, viewing, ready, restored }: the app's windows
const activity = new Map(); // agentId -> { emoji, text } enquanto trabalha
const attention = new Map(); // agentId -> 'reply' | 'approval' | 'question': esperando você (Dock e ícone na lista)
const attached = new Map(); // agentId -> Set of window ids with its terminal; the first answers for it
let hookPort = null;
const hookToken = crypto.randomBytes(16).toString('hex');
let usageState = {}; // perfil (.claude, .codex...) -> { provider, status, label, windows, updatedAt... }
let usageFile = null;

// ---------- Ajustes ----------

// O config.json do projeto dá os valores iniciais; o que você muda na tela de
// ajustes fica em <data>/settings.json e vale por cima dele.
// "platforms": { "linux": {...} } troca valores só naquele sistema (o resto vale para todos).
function bundledConfig() {
  try {
    const { platforms, ...config } = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config.json'), 'utf8'));
    return { ...config, ...(platforms?.[process.platform] || {}) };
  } catch {
    return {};
  }
}

const SETTINGS_DEFAULTS = {
  language: i18n.FALLBACK,
  theme: Themes.DEFAULT, // a theme of renderer/themes.js, or 'system' (light or dark, as the computer)
  agentCommand: 'claude {args}',
  codexCommand: 'codex {args}',
  customCommand: 'gemini -m {model}', // comando padrão de "Outra CLI"; cada agente pode ter o seu
  agentVisibility: 'all', // 'all' = todos os agentes do app; 'office' = só os da mesma pasta
  // Which conversations come back when the app opens: 'all', 'office' (the office picked last
  // time) or 'active' (only the one that was on screen). The rest stay paused.
  restoreSessions: 'all',
  idleLeave: true, // an agent with nothing going on for idleLeaveHours leaves the office
  idleLeaveHours: 4,
  defaultProvider: 'claude',
  defaultCwd: '~',
  defaultModel: '',
  defaultEffort: '',
  fontFamily: 'Menlo, "SF Mono", Monaco, monospace',
  fontSize: 13,
  cursorBlink: true,
  scrollback: 10000,
  notifications: true,
  dockBounce: true,
  dockBadge: true,
  keepAwake: 'off', // não deixa o computador dormir: 'tasks' (tarefa recorrente ou gatilho ativo) ou 'always' (app aberto)
  updateCheck: true, // checks version.json on GitHub Pages for a newer main (src/updates.js)
  checkpoints: true, // foto da pasta de trabalho a cada pedido
  checkpointsKeep: 40,
  worktreeDefault: false, // agentes novos já em branch separado
  worktreeDir: '', // '' = dentro dos dados do app
  branchPrefix: 'mini-office/',
  prDraft: false,
};

const VISIBILITIES = ['all', 'office'];
const RESTORES = ['all', 'office', 'active'];
const KEEP_AWAKES = ['off', 'tasks', 'always'];
// Do mais fechado ao mais aberto: só as notas que o agente criou; todas as do escritório
// dele; também as de outros escritórios. ('team' era um nível antigo e vira 'project'.)
const NOTES_ACCESS = ['self', 'project', 'all'];

let settingsFile = null;

function cleanSettings(raw, base) {
  const out = { ...base };
  const str = (k) => typeof raw[k] === 'string' && raw[k].trim() && (out[k] = raw[k].trim());
  const bool = (k) => typeof raw[k] === 'boolean' && (out[k] = raw[k]);
  const num = (k, min, max) => {
    const n = Number(raw[k]);
    if (raw[k] !== undefined && raw[k] !== '' && Number.isFinite(n)) out[k] = Math.round(Math.min(max, Math.max(min, n)));
  };
  if (typeof raw.language === 'string' && i18n.has(raw.language)) out.language = raw.language;
  if (Themes.has(raw.theme)) out.theme = raw.theme;
  str('agentCommand');
  str('codexCommand');
  str('customCommand');
  str('defaultCwd');
  str('fontFamily');
  if (VISIBILITIES.includes(raw.agentVisibility)) out.agentVisibility = raw.agentVisibility;
  if (RESTORES.includes(raw.restoreSessions)) out.restoreSessions = raw.restoreSessions;
  // Legacy: the Notes extension reads it once and keeps its own copy (ctx.legacy).
  if (NOTES_ACCESS.includes(raw.notesAccess)) out.notesAccess = raw.notesAccess;
  else if (raw.notesAccess === 'team') out.notesAccess = 'project';
  if (PROVIDERS.includes(raw.defaultProvider)) out.defaultProvider = raw.defaultProvider;
  if (raw.defaultModel !== undefined) out.defaultModel = pick(raw.defaultModel, MODELS);
  if (raw.defaultEffort !== undefined) out.defaultEffort = pick(raw.defaultEffort, EFFORTS);
  bool('idleLeave');
  num('idleLeaveHours', 1, 168);
  num('fontSize', 9, 28);
  num('scrollback', 1000, 100000);
  bool('cursorBlink');
  bool('notifications');
  bool('dockBounce');
  bool('dockBadge');
  // Legacy: the phone access was in the app; the Remote extension reads it once (ctx.legacy).
  if (raw.remoteEnabled === true) out.remoteEnabled = true;
  // Era liga/desliga: ligado valia só com tarefas.
  if (typeof raw.keepAwake === 'boolean') out.keepAwake = raw.keepAwake ? 'tasks' : 'off';
  else if (KEEP_AWAKES.includes(raw.keepAwake)) out.keepAwake = raw.keepAwake;
  bool('updateCheck');
  bool('checkpoints');
  num('checkpointsKeep', 5, 200);
  bool('worktreeDefault');
  bool('prDraft');
  if (typeof raw.worktreeDir === 'string') {
    const dir = raw.worktreeDir.trim();
    if (!dir || path.isAbsolute(expandHome(dir))) out.worktreeDir = dir;
  }
  if (raw.branchPrefix !== undefined && worktrees.cleanPrefix(raw.branchPrefix) !== null) out.branchPrefix = worktrees.cleanPrefix(raw.branchPrefix);
  return out;
}

function baseSettings() {
  return cleanSettings(bundledConfig(), SETTINGS_DEFAULTS);
}

function loadSettings() {
  settingsFile = path.join(dataDir, 'settings.json');
  let saved = {};
  try {
    saved = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
  } catch {}
  settings = cleanSettings(saved, baseSettings());
  i18n.setLanguage(settings.language);
}

function saveSettings() {
  fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
  const tmp = settingsFile + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(settings, null, 2));
  fs.renameSync(tmp, settingsFile);
}

function publicSettings() {
  return { ...settings, defaultCwdPath: expandHome(settings.defaultCwd), defaults: baseSettings() };
}

function expandHome(p) {
  return p.startsWith('~') ? path.join(os.homedir(), p.slice(1)) : p;
}

// ---------- Persistência dos agentes ----------

function loadAgents() {
  store = openStore(dataDir);
  ({ agents, offices, officeOrder, boards, me, notes: projectNotes } = store.data);
  if (!me.name || PLACEHOLDER_ME_NAMES.includes(me.name)) me.name = systemFirstName();
  const notesMoved = migrateNotes();
  // Old current-task tags (typed by hand, with a link, up to 60 characters): the agents write
  // their own now.
  let tagsGone = false;
  for (const agent of agents) {
    if (agent.task && (agent.task.url || String(agent.task.text || '').length > CURRENT_TASK_MAX)) {
      agent.task = null;
      tagsGone = true;
    }
  }
  // Profession typed by hand with the name of a ready-made role: becomes that role.
  let rolesSet = false;
  for (const agent of agents) {
    const role = agent.role ? '' : roles.roleFromText(agent.profession, (id) => i18n.everywhere(`role.${id}.name`));
    if (role) {
      agent.role = role;
      agent.profession = '';
      rolesSet = true;
    }
  }
  if (toolRules.migrate(offices, agents) || notesMoved || tagsGone || rolesSet) saveAgents();
}

// Notas antigas: um texto por escritório e um por agente. Viram notas da lista do escritório,
// com quem escreveu como autor. Devolve true se mudou algo.
function migrateNotes() {
  let changed = false;
  for (const [cwd, value] of Object.entries(projectNotes)) {
    if (Array.isArray(value)) continue;
    const text = cleanNotes(value);
    if (text) projectNotes[cwd] = [newNote({ author: 'me', authorName: me.name }, text)];
    else delete projectNotes[cwd];
    changed = true;
  }
  for (const agent of agents) {
    if (!('notes' in agent)) continue;
    const text = cleanNotes(agent.notes);
    delete agent.notes;
    changed = true;
    if (text) (projectNotes[agent.cwd] ||= []).push(newNote({ author: agent.id, authorName: agent.name }, text));
  }
  return changed;
}

// O formulário de perfil já gravou o texto padrão (me.defaultName) como se fosse o nome.
const PLACEHOLDER_ME_NAMES = ['Me', 'Eu', 'Yo'];

function systemFirstName() {
  // sem nome completo no sistema: fica com o usuário
  const fullName = platform.systemFullName();
  return (fullName || os.userInfo().username).split(/\s+/)[0];
}

function saveAgents() {
  store.save({ agents, offices, officeOrder, boards, me, notes: projectNotes });
}

// Arquivo ilegível vai para data/corrupt e o resto carrega; a pessoa precisa saber.
function reportStoreProblems() {
  if (!store.problems.length) return;
  dialog.showMessageBox(localWindow()?.win, {
    type: 'warning',
    message: t('store.recovered', { count: store.problems.length }),
    detail: t('store.recoveredDetail', { path: path.join(store.root, 'corrupt') }),
  });
}

function findAgent(id) {
  return agents.find((a) => a.id === id);
}

// Name shown for the agent's profession: the ready-made role in the app's language, or the free text.
const professionOf = (a) => (roles.cleanRole(a.role) ? t(`role.${a.role}.name`) : a.profession || '');

function publicAgent(a) {
  return {
    id: a.id,
    name: a.name,
    cwd: a.cwd,
    role: roles.cleanRole(a.role),
    profession: professionOf(a),
    instructions: a.instructions,
    appearance: a.appearance || null,
    provider: providerOf(a),
    model: a.model || '',
    effort: a.effort || '',
    command: a.command || '',
    toolRules: a.toolRules || [],
    // Modelo e effort que ele tinha na outra ferramenta, para o formulário oferecer de volta.
    parked: Object.fromEntries(
      Object.entries(a.parked || {}).map(([provider, p]) => [provider, { model: p.model || '', effort: p.effort || '' }]),
    ),
    task: a.task || null,
    summary: a.summary || null,
    isolated: !!a.isolated,
    worktree: a.isolated && a.worktree ? { branch: a.worktree.branch, base: a.worktree.base, path: a.worktree.path } : null,
    running: running.has(a.id),
    activity: activity.get(a.id) || null,
    attention: attention.get(a.id) || null,
    background: background.list(a.id),
  };
}

// ---------- Montagem do comando do Claude ----------

function shellQuote(s) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

// Procura o arquivo da sessão em qualquer diretório de config do Claude
// (~/.claude, ~/.claude-personal, $CLAUDE_CONFIG_DIR...).
function claudeConfigDirs() {
  const home = os.homedir();
  const dirs = new Set();
  if (process.env.CLAUDE_CONFIG_DIR) dirs.add(process.env.CLAUDE_CONFIG_DIR);
  for (const name of fs.readdirSync(home)) {
    if (name.startsWith('.claude')) dirs.add(path.join(home, name));
  }
  return dirs;
}

const codexHomes = () => providers.codexHomes(os.homedir());

function findSessionFile(sessionId, provider = 'claude') {
  if (provider === 'codex') return providers.findCodexSession(codexHomes(), sessionId);
  for (const dir of claudeConfigDirs()) {
    const projects = path.join(dir, 'projects');
    let entries = [];
    try {
      entries = fs.readdirSync(projects);
    } catch {
      continue;
    }
    for (const p of entries) {
      const file = path.join(projects, p, `${sessionId}.jsonl`);
      if (fs.existsSync(file)) return file;
    }
  }
  return null;
}

// Caminho do .jsonl de cada agente, guardado depois que aparece (procurar é caro).
// A chave é o id da sessão: quando o agente troca de sessão (nova, /clear), o caminho muda.
const sessionFiles = new Map(); // sessionId -> caminho

function sessionFileOf(agent) {
  const id = agent.sessionId;
  if (!id) return null;
  let file = sessionFiles.get(id);
  if (file && fs.existsSync(file)) return file;
  file = findSessionFile(id, providerOf(agent));
  if (file) sessionFiles.set(id, file);
  else sessionFiles.delete(id);
  return file;
}

// Guarda o id da sessão em que o agente está. O SessionStart chega ao abrir, ao
// retomar, depois do /clear (que cria uma sessão nova) e depois de compactar; os
// outros eventos também trazem o id, então qualquer troca fica registrada.
function rememberSession(agent, sessionId) {
  if (typeof sessionId !== 'string' || !/^[0-9a-f-]{36}$/i.test(sessionId)) return;
  if (agent.sessionId === sessionId) return;
  agent.sessionId = sessionId;
  agent.sessionAt = new Date().toISOString();
  noteSession(agent);
  saveAgents();
}

// Todas as sessões que o agente já teve, para somar o consumo e buscar no histórico.
const SESSIONS_KEPT = 300;
function noteSession(agent) {
  const id = agent.sessionId;
  if (!id) return;
  const list = (agent.sessions || []).filter((s) => s.id !== id);
  agent.sessions = [...list, { id, provider: providerOf(agent), at: new Date().toISOString() }].slice(-SESSIONS_KEPT);
}

function agentSessionFiles(agent) {
  const ids = new Map((agent.sessions || []).map((s) => [s.id, s.provider || 'claude']));
  if (agent.sessionId) ids.set(agent.sessionId, providerOf(agent));
  const files = [];
  for (const [id, provider] of ids) {
    let file = sessionFiles.get(id);
    if (!file || !fs.existsSync(file)) {
      file = findSessionFile(id, provider);
      if (file) sessionFiles.set(id, file);
    }
    if (file) files.push(file);
  }
  return files;
}

const agentUsage = (agent) => tokens.agentSummary(agentSessionFiles(agent));

// Tamanho máximo do resumo do que o agente vem trabalhando (set_work_summary) e do rótulo da
// tarefa atual sob o nome dele (set_current_task), os dois escritos pelo próprio agente.
const WORK_SUMMARY_MAX = 256;
const CURRENT_TASK_MAX = 20;

// Texto que vai para --append-system-prompt ('' = nenhum).
function buildPersona(agent) {
  const role = roles.cleanRole(agent.role);
  const profession = professionOf(agent).trim();
  const instructions = (agent.instructions || '').trim();
  const lines = [t('persona.intro', { name: agent.name })];
  if (profession) lines.push(t('persona.profession', { profession }));
  if (role) lines.push(roles.promptOf(role));
  if (hookPort && providerOf(agent) !== 'custom') {
    // a outra CLI não tem as ferramentas
    lines.push(t('persona.team'));
    lines.push(t('persona.current', { max: CURRENT_TASK_MAX }));
    lines.push(t('persona.summary', { max: WORK_SUMMARY_MAX }));
  }
  if (instructions) {
    lines.push(
      '',
      t('persona.instructions'),
      '',
      instructions,
    );
  }
  return lines.join('\n');
}

// O system prompt foi congelado com outro texto? Sem snapshotPrompt (agentes
// antigos), não dá para saber: considera que mudou.
function personaChanged(agent, persona) {
  if (agent.snapshotPrompt !== undefined) return agent.snapshotPrompt !== persona;
  return true;
}

const TEAM_TOOLS = [
  'list_agents',
  'send_task',
  'add_task',
  'list_tasks',
  'update_task',
  'move_task',
  'delete_task',
  'read_notes',
  'edit_notes',
  'create_checklist',
  'update_checklist',
  'set_current_task',
  'set_work_summary',
  'open_page',
];

const mcpUrl = (agent) => `http://127.0.0.1:${hookPort}/mcp/${hookToken}/${agent.id}`;
const hookUrl = (agent) => `http://127.0.0.1:${hookPort}/hook/${hookToken}/${agent.id}`;

function mcpConfig(agent) {
  return JSON.stringify({
    mcpServers: {
      'mini-office': { type: 'http', url: mcpUrl(agent) },
    },
  });
}

// Hooks que avisam o Mini Office do que o agente está fazendo. A saída vai
// para /dev/null: no UserPromptSubmit ela entraria no contexto do Claude.
// Claude Code's "auto" theme takes the terminal's colors and changes with them. A theme of the
// person's own (colorblind, ANSI, custom) stays; plain dark or light gives way to the app's.
function followsAppTheme(cwd) {
  const files = [
    ...[...claudeConfigDirs()].flatMap((dir) => [path.join(dir, 'settings.json'), path.join(dir, '.claude.json')]),
    path.join(os.homedir(), '.claude.json'),
    path.join(cwd, '.claude', 'settings.json'),
    path.join(cwd, '.claude', 'settings.local.json'),
  ];
  return files.every((file) => {
    try {
      return [undefined, 'auto', 'dark', 'light'].includes(JSON.parse(fs.readFileSync(file, 'utf8')).theme);
    } catch {
      return true;
    }
  });
}

function hookSettings(agent) {
  const command = `curl -s -m 2 -o /dev/null -X POST -H 'Content-Type: application/json' --data-binary @- ${hookUrl(agent)} >/dev/null 2>&1 || true`;
  const hook = [{ hooks: [{ type: 'command', command }] }];
  const toolHook = [{ matcher: '*', hooks: [{ type: 'command', command }] }];
  // Servidores MCP da pasta que este agente não pode usar (dados do escritório).
  const { deny: mcpDeny = [], disabledMcpjsonServers } = mcpAccess.blockSettings(mcpAccess.deniedFor(offices[agent.cwd]?.mcpAccess, agent.id));
  // Bloqueios de ferramentas: os do escritório mais os do agente.
  const ruleDeny = toolRules.rulesFor(offices[agent.cwd], agent);
  const deny = [...new Set([...mcpDeny, ...ruleDeny])];
  return JSON.stringify({
    // As ferramentas da equipe não pedem aprovação: delegar é o trabalho delas.
    permissions: {
      // As de extensão que só leem (readOnly) também não.
      allow: [...TEAM_TOOLS, ...mcpExtTools.filter((tool) => tool.readOnly === true).map((tool) => tool.name)].map((name) => `mcp__mini-office__${name}`),
      ...(deny.length ? { deny } : {}),
      // Arquivos que você mandou pelo celular: o agente lê sem pedir licença.
      // A pasta de artefatos também: é onde ele salva as páginas do painel.
      additionalDirectories: [uploads().ensureDir(agent.id), ensureArtifactsDir(agent)],
    },
    ...(disabledMcpjsonServers ? { disabledMcpjsonServers } : {}),
    ...(followsAppTheme(agent.cwd) ? { theme: 'auto' } : {}),
    disableAgentView: true, // a sessão fica neste terminal (ver CLAUDE_CODE_DISABLE_AGENT_VIEW)
    hooks: {
      SessionStart: hook,
      UserPromptSubmit: hook,
      PreToolUse: toolHook,
      Notification: hook,
      Stop: hook,
      SubagentStop: hook,
    },
    ...(hasOwnStatusLine(agent.cwd) ? {} : { statusLine: statusLineSetting() }),
  });
}

// ---------- Estado da interface (data/ui.json) ----------
// Relógio de horas, larguras dos painéis, aba aberta... Antes ficava no
// localStorage, que é binário e a pessoa não consegue abrir.

let uiFile = null;
let uiState = {};
let uiTimer = null;
let restore = createRestore([]); // conversations to reopen at launch

function loadUi() {
  uiFile = path.join(dataDir, 'ui.json');
  try {
    const saved = JSON.parse(fs.readFileSync(uiFile, 'utf8'));
    uiState = saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
  } catch {
    uiState = {};
  }
  restore = createRestore(uiState[OPEN_SESSIONS_KEY]);
}

function writeUi() {
  clearTimeout(uiTimer);
  uiTimer = null;
  try {
    const tmp = uiFile + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(uiState, null, 2));
    fs.renameSync(tmp, uiFile);
  } catch (err) {
    console.warn('[ui] não salvou', err.message);
  }
}

function setUiValue(key, value) {
  if (value === null || value === undefined) delete uiState[key];
  else uiState[key] = value;
}

// Agents with an open session, so the next launch (after a quit, an update or a crash)
// reopens the same conversations. Kept up to date as sessions start and stop; quitting
// stops every session, so it freezes the list first.
const OPEN_SESSIONS_KEY = 'openSessions';
let quitting = false;

function saveOpenSessions() {
  if (quitting || !uiFile) return;
  setUiValue(OPEN_SESSIONS_KEY, [...running.keys()]);
  if (!uiTimer) uiTimer = setTimeout(writeUi, 1000);
}

function freezeOpenSessions() {
  if (quitting) return;
  saveOpenSessions();
  quitting = true;
}

ipcMain.on('ui:load', (e) => {
  const { windows: _saved, ...state } = uiState;
  for (const key of OWN_KEYS) delete state[key];
  e.returnValue = { ...state, ...(windows.get(e.sender.id)?.ui || {}) };
});

// O relógio muda a cada 10 s: junta as mudanças antes de gravar.
ipcMain.on('ui:set', (e, key, value) => {
  setUiValue(String(key), value);
  const w = windows.get(e.sender.id);
  if (!OWN_KEYS.has(key)) sendOthers(e.sender.id, 'ui:changed', key, value);
  else if (w) {
    if (value === null || value === undefined) delete w.ui[key];
    else w.ui[key] = value;
    saveWindows();
  }
  if (!uiTimer) uiTimer = setTimeout(writeUi, 1000);
});

// Valores que estavam no localStorage, na primeira abertura depois da mudança.
ipcMain.on('ui:import', (e, values) => {
  for (const [key, value] of Object.entries(values || {})) if (!(key in uiState)) setUiValue(key, value);
  uiState.importedLocalStorage = true;
  writeUi();
  e.returnValue = uiState;
});

// ---------- Consumo da conta ----------

function loadUsage() {
  usageFile = path.join(dataDir, 'usage.json');
  try {
    usageState = JSON.parse(fs.readFileSync(usageFile, 'utf8'));
  } catch {
    usageState = {};
  }
}

function setUsageState(next) {
  usageState = next;
  try {
    fs.writeFileSync(usageFile, JSON.stringify(usageState, null, 2));
  } catch (err) {
    console.warn('[consumo] não salvou', err.message);
  }
  send('usage:changed', usageState);
  for (const hook of usageHooks) {
    try {
      hook.fn(usageState);
    } catch (err) {
      console.warn(`[ext:${hook.ext}] usage.onChange`, err);
    }
  }
}
const usageHooks = []; // extensions following the accounts' usage: { ext, fn(state) }

function onUsage(payload) {
  const next = usage.merge(usageState, payload);
  if (next) setUsageState(next);
}

// Consulta todas as instalações, sem depender de nenhum agente ter respondido.
function refreshUsage() {
  return usageProbe
    .probeAll({
      home: os.homedir(),
      env: shellEnv(),
      cwd: app.getPath('userData'),
      onInstalls: (installs) => setUsageState(usage.syncInstalls(usageState, installs)),
      onResult: (install, result) => setUsageState(usage.applyProbe(usageState, install, result)),
    })
    .catch((err) => console.warn('[consumo] consulta falhou', err.message));
}

// O --settings substituiria uma status line que a pessoa já usa. Nesse caso o app
// deixa a dela no lugar e fica sem os números de consumo.
function hasOwnStatusLine(cwd) {
  const files = [
    ...[...claudeConfigDirs()].map((dir) => path.join(dir, 'settings.json')),
    path.join(cwd, '.claude', 'settings.json'),
    path.join(cwd, '.claude', 'settings.local.json'),
  ];
  return files.some((file) => {
    try {
      return !!JSON.parse(fs.readFileSync(file, 'utf8')).statusLine;
    } catch {
      return false;
    }
  });
}

// Manda o payload da status line para o app e não imprime nada no terminal.
function statusLineSetting() {
  const url = `http://127.0.0.1:${hookPort}/usage/${hookToken}`;
  return {
    type: 'command',
    command: `curl -s -m 2 -o /dev/null -X POST -H 'Content-Type: application/json' --data-binary @- ${url} >/dev/null 2>&1 || true`,
  };
}

// Modelo e effort escolhidos no formulário ('' = padrão da ferramenta).
const pick = (v, list) => (list.includes(v) ? v : '');

// resume = true continua a última sessão; senão começa uma nova.
function claudeArgs(agent, resume) {
  const args = ['-n', agent.name];
  if (agent.model) args.push('--model', agent.model);
  if (agent.effort) args.push('--effort', agent.effort);
  if (hookPort) args.push('--settings', hookSettings(agent), '--mcp-config', mcpConfig(agent));
  const persona = buildPersona(agent);
  if (persona) args.push('--append-system-prompt', persona);

  if (resume && agent.sessionId && findSessionFile(agent.sessionId)) {
    args.push('--resume', agent.sessionId);
    // O Claude congela o system prompt na 1ª mensagem da conversa. Se a
    // persona mudou desde então, pede para ele usar o texto novo.
    if (personaChanged(agent, persona)) args.push('--system-prompt-snapshot', 'off');
  } else {
    agent.sessionId = crypto.randomUUID();
    agent.sessionAt = new Date().toISOString();
    args.push('--session-id', agent.sessionId);
    noteSession(agent);
    agent.snapshotPrompt = persona;
    saveAgents();
  }
  return args.map(shellQuote).join(' ');
}

// O Codex não aceita escolher o id da sessão: ele só chega nos hooks, depois do primeiro
// pedido. Até lá o agente fica sem sessão para continuar.
function codexAgentArgs(agent, resume) {
  const resumeId = resume && agent.sessionId && findSessionFile(agent.sessionId, 'codex') ? agent.sessionId : null;
  if (!resumeId) {
    agent.sessionId = null;
    agent.sessionAt = null;
    saveAgents();
  }
  const args = providers.codexArgs({
    model: agent.model,
    effort: agent.effort,
    persona: buildPersona(agent),
    resumeId,
    mcpUrl: hookPort ? mcpUrl(agent) : null,
  });
  return args.map(shellQuote).join(' ');
}

// Persona da "Outra CLI": vai num arquivo, que o comando pode ler com {persona_file}.
function personaFile(agent) {
  const file = path.join(dataDir, 'personas', `${agent.id}.md`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, buildPersona(agent));
  return file;
}

function agentScript(agent, resume) {
  if (providerOf(agent) === 'custom') {
    agent.sessionId = null; // sem sessão para continuar
    return withSetupPrefix(
      agent,
      providers.customCommand(agent.command || settings.customCommand, {
        model: agent.model,
        effort: agent.effort,
        personaFile: personaFile(agent),
        quote: shellQuote,
      }),
    );
  }
  const codex = providerOf(agent) === 'codex';
  const args = codex ? codexAgentArgs(agent, resume) : claudeArgs(agent, resume);
  const command = codex ? settings.codexCommand : settings.agentCommand;
  const cmd = command.includes('{args}') ? command.replaceAll('{args}', args) : `${command} ${args}`;
  return withSetupPrefix(agent, cmd);
}

function withSetupPrefix(agent, cmd) {
  // Setup do escritório num worktree novo: roda uma vez, na frente de você, antes do agente.
  const setup = agent.isolated && agent.worktree?.setupPending ? offices[agent.cwd]?.setupScript : '';
  if (setup) {
    cmd = `printf '\\033[90m%s\\033[0m\\n' ${shellQuote(t('setup.running'))}; ( ${setup} ); printf '\\n'; ${cmd}`;
    agent.worktree.setupPending = false;
    saveAgents();
  }
  // Quando a ferramenta sair, o processo termina junto e o agente sai do escritório.
  return cmd;
}

// ---------- PTY ----------

function shellEnv() {
  // Remove variáveis que o `npm start` injeta (quebram o nvm, por exemplo).
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([k]) =>
        !/^npm_/i.test(k) &&
        !k.startsWith('ELECTRON_') &&
        k !== 'INIT_CWD' &&
        // Variáveis de uma sessão do Claude Code que tenha aberto o app (ex.: rodar
        // `npm start` de dentro do Claude). Herdadas, elas fazem o agente virar
        // "sessão filha" (sem histórico salvo) e forçam o perfil errado.
        !/^(CLAUDECODE|CLAUDE_CODE_.*|CLAUDE_CONFIG_DIR|CLAUDE_PID|CLAUDE_EFFORT|CLAUDE_AGENT_SDK_VERSION)$/.test(k),
    ),
  );
  env.TERM = 'xterm-256color';
  env.COLORTERM = 'truecolor';
  env.TERM_PROGRAM = 'MiniOffice';
  // O Claude Code não conhece o MiniOffice e escreveria os links como texto puro; links longos
  // quebram em várias linhas e o clique abre a URL cortada. Com OSC 8 a URL vai inteira.
  env.FORCE_HYPERLINK = '1';
  if (!env.LANG) env.LANG = 'en_US.UTF-8';
  return env;
}

// ---------- Pastas ausentes ----------

// Só conta como ausente o que de fato não existe: um erro de permissão, por exemplo,
// não pode travar os agentes.
function folderMissing(dir) {
  try {
    return !fs.statSync(dir).isDirectory();
  } catch (err) {
    return err.code === 'ENOENT' || err.code === 'ENOTDIR';
  }
}

let missingFolders = [];

// A pasta pode ser renomeada ou apagada a qualquer momento, e a interface precisa saber.
function checkFolders() {
  const missing = [...new Set(agents.map((a) => a.cwd))].filter(folderMissing).sort();
  if (missing.join('\n') !== missingFolders.join('\n')) {
    missingFolders = missing;
    send('folders:missing', missing);
  }
  return missing;
}

setInterval(checkFolders, 3000).unref?.();

// O Claude Code guarda histórico e memória em projects/<caminho da pasta com tudo que
// não é letra ou número trocado por "-">. Leva tudo para o caminho novo, sem sobrescrever:
// o que já existe no destino fica como está. Se falhar, o --resume ainda acha a sessão pelo id.
const claudeProjectName = (cwd) => cwd.replace(/[^a-zA-Z0-9]/g, '-');

function moveClaudeProject(from, to) {
  for (const dir of claudeConfigDirs()) {
    const src = path.join(dir, 'projects', claudeProjectName(from));
    const dest = path.join(dir, 'projects', claudeProjectName(to));
    if (src === dest || !fs.existsSync(src)) continue;
    try {
      fs.mkdirSync(dest, { recursive: true });
      for (const entry of fs.readdirSync(src)) {
        const target = path.join(dest, entry);
        if (!fs.existsSync(target)) fs.renameSync(path.join(src, entry), target);
      }
      if (!fs.readdirSync(src).length) fs.rmdirSync(src);
    } catch (err) {
      console.warn('[pastas] falha ao mover o histórico', err.message);
    }
  }
}

// Retorna false se a pasta do agente não existe: ele não inicia em outro lugar.
// owner: the window that started it and already shows its terminal. The others are told to open theirs.
function startAgent(agent, cols, rows, { resume = false, owner = null } = {}) {
  if (running.has(agent.id)) return true;
  if (folderMissing(agent.cwd)) return false;
  const userShell = platform.defaultShell();
  const cwd = workDir(agent);
  if (folderMissing(cwd)) return false;
  const codex = providerOf(agent) === 'codex';
  const env = { ...shellEnv(), ...agentVars(agent) };
  if (codex && hookPort) env[providers.CODEX_HOOK_URL_ENV] = hookUrl(agent);
  // Sem a lista de agentes do Claude Code: o ← num prompt vazio jogava a sessão para background,
  // fora deste terminal (sem os hooks do app, sem o áudio) e o agente parecia parado.
  if (providerOf(agent) === 'claude') env.CLAUDE_CODE_DISABLE_AGENT_VIEW = '1';

  const proc = pty.spawn(userShell, ['-l', '-i', '-c', agentScript(agent, resume)], {
    name: 'xterm-256color',
    cols: cols || 100,
    rows: rows || 30,
    cwd,
    env,
  });

  screens.open(agent.id, cols || 100, rows || 30, {
    onColorQuery: (code, data) => running.get(agent.id) === proc && proc.write(Themes.colorReply(currentTheme(), code, data)),
  });
  let startup = codex ? '' : null; // saída do Codex até ele avisar que está pronto
  const custom = providerOf(agent) === 'custom';
  if (custom) customState.set(agent.id, { lastOutput: 0, turnAt: 0 });
  proc.onData((data) => {
    if (running.get(agent.id) === proc) screens.write(agent.id, data);
    if (custom) customState.get(agent.id) && (customState.get(agent.id).lastOutput = Date.now());
    send('pty:data', agent.id, data, screens.version(agent.id));
    if (startup === null) return;
    // A sequência pode vir partida entre dois pedaços da saída.
    startup = (startup + data).slice(-providers.CODEX_READY_MARK.length * 2);
    if (startup.includes(providers.CODEX_READY_MARK) && running.get(agent.id) === proc) {
      startup = null;
      markReady(agent.id);
      setActivity(agent.id, describeHook({ hook_event_name: 'SessionStart' }));
    }
  });
  proc.onExit(({ exitCode }) => {
    // Ignora a saída de um processo que já foi substituído (reinício).
    if (running.get(agent.id) !== proc) return;
    running.delete(agent.id);
    saveOpenSessions();
    agentGone(agent.id);
    setActivity(agent.id, null);
    if (background.reset(agent.id)) sendBackground(agent.id);
    send('pty:exit', agent.id, exitCode);
  });

  running.set(agent.id, proc);
  idle.touch(agent.id);
  if (owner !== null) attached.set(agent.id, new Set([owner, ...(attached.get(agent.id) || [])]));
  sendOthers(owner, 'agent:started', agent.id);
  saveOpenSessions();
  background.baseline(agent.id, codex ? null : sessionFileOf(agent));
  sendBackground(agent.id);
  remoteAgentsChanged();
  return true;
}

function stopAgent(id) {
  const proc = running.get(id);
  if (!proc) return;
  running.delete(id);
  saveOpenSessions();
  workRepos.delete(id);
  agentGone(id);
  setActivity(id, null);
  if (background.reset(id)) sendBackground(id);
  proc.kill();
  remoteAgentsChanged();
}

// ---------- Tarefas em background ----------

function sendBackground(id) {
  send('agent:background', id, background.list(id));
}

// O histórico lido aqui é o formato do Claude Code; o Codex fica sem a lista de tarefas em background.
function checkBackground(agent) {
  if (!running.has(agent.id) || providerOf(agent) !== 'claude') return;
  try {
    if (background.scan(agent.id, sessionFileOf(agent))) sendBackground(agent.id);
  } catch (err) {
    console.warn('[background] falha ao ler a sessão', err.message);
  }
}

// As tarefas terminam sem hook nenhum, então o histórico é relido de tempos em tempos
// (só o que entrou no arquivo desde a última leitura).
setInterval(() => {
  for (const agent of agents) checkBackground(agent);
}, 2000).unref?.();

// Tarefa parada pela interface do Claude Code não aparece no histórico: confere se o
// processo dela ainda está vivo (arquivo de saída aberto).
let sweeping = false;
setInterval(async () => {
  if (sweeping) return;
  sweeping = true;
  try {
    for (const agent of agents) {
      if (running.has(agent.id) && (await background.sweep(agent.id))) sendBackground(agent.id);
    }
  } catch (err) {
    console.warn('[background] falha ao conferir as tarefas', err.message);
  } finally {
    sweeping = false;
  }
}, 5000).unref?.();

// ---------- Atividade (hooks do Claude) ----------

function setActivity(id, value) {
  if (value) activity.set(id, value);
  else activity.delete(id);
  send('agent:activity', id, value || null);
  if (!value) clearAttention(id);
}

// ---------- Avisos (Dock e notificações do sistema) ----------

const notifications = new Map(); // agentId -> Notification (referência evita o coletor de lixo)

function updateBadge() {
  app.setBadgeCount(settings.dockBadge ? attention.size : 0);
}

function clearAttention(id) {
  if (!attention.delete(id)) return;
  notifications.get(id)?.close();
  notifications.delete(id);
  updateBadge();
  send('agent:attention', id, false);
}

// Você viu o agente: tira o aviso e, se ele estava "Chamando você", troca por
// "Esperando você" (ele continua parado, mas já não está chamando).
const seenActivity = () => ({ emoji: '⏳', key: 'waiting', text: t('activity.waiting') });

function markSeen(id) {
  clearAttention(id);
  if (activity.get(id)?.key === 'calling') setActivity(id, seenActivity());
}

const windowInUse = (w) => (w.win ? w.win.isFocused() : w.focused);
const focusedWindow = () => [...windows.values()].find(windowInUse) || null;
const windowFocused = () => !!focusedWindow();

function showWindow(w) {
  if (!w) return;
  if (w.win.isMinimized()) w.win.restore();
  w.win.show();
  w.win.focus();
}

// Opens the agent in the window that already shows it, else in the one used last.
function focusAgent(id) {
  const w = localWindows().reverse().find((x) => x.viewing === id) || localWindow();
  if (!w) return;
  showWindow(w);
  sendTo(w.id, 'agent:focus', id);
}

// Modo foco: até essa hora, sem pulo no Dock nem notificação. Não é salvo: reabrir o app desliga.
let quietUntil = 0;

ipcMain.handle('alerts:quiet', (_e, minutes) => {
  const n = Number(minutes);
  quietUntil = n > 0 ? Date.now() + Math.min(n, 24 * 60) * 60000 : 0;
  send('alerts:quiet', quietUntil);
  return quietUntil;
});
ipcMain.handle('alerts:quietUntil', () => (Date.now() < quietUntil ? quietUntil : 0));

// O agente parou para esperar você: pedido de aprovação/pergunta (urgent) ou resposta nova (kind 'reply').
function requestAttention(agent, { kind, urgent, body }) {
  const id = agent.id;
  // Você já está olhando para ele: não precisa avisar.
  if (focusedWindow()?.viewing === id) return;
  const already = attention.has(id);
  // Um pedido de aprovação vale mais que a resposta nova que já estava marcada.
  if (already && !(urgent && attention.get(id) === 'reply')) return;
  attention.set(id, kind);
  updateBadge();
  const front = mainWindow();
  for (const w of windows.values()) sendTo(w.id, 'agent:attention', id, kind, w === front); // one window plays the sound
  remoteNotify('agent:attention', [id, kind]);
  if (already) return; // já avisou no Dock e na notificação

  if (windowFocused()) return; // com a janela na frente, basta a bolinha na lista
  if (Date.now() < quietUntil) return; // modo foco: só a bolinha na lista e o número no Dock
  // 'critical' pula até o app ganhar foco; 'informational' pula uma vez.
  if (settings.dockBounce) app.dock?.bounce(urgent ? 'critical' : 'informational');
  if (settings.notifications) notify(id, agent.name, body, { approval: kind === 'approval' });
  // The extensions hear it too (the Remote extension pushes it to the phones). Same rules as the
  // system notification (window in the back, no focus mode), but not tied to its setting.
  extensionHost?.emit('alert', { agentId: id, title: agent.name, body, kind });
}

// O Electron de desenvolvimento só tem assinatura ad hoc, e o macOS recusa notificações dele
// (UNErrorDomain error 1). Nesse caso a notificação sai pelo osascript, que não precisa de
// assinatura, mas o clique nela não abre o agente.
let nativeNotifications = Notification.isSupported();

function notify(id, title, body, { approval = false } = {}) {
  if (!nativeNotifications) return notifyViaScript(title, body);
  // Pedido de aprovação: botões Aprovar e Negar (só no macOS; nos outros o clique abre o agente).
  const actions =
    approval && process.platform === 'darwin'
      ? [
          { type: 'button', text: t('approve.allow') },
          { type: 'button', text: t('approve.deny') },
        ]
      : [];
  const n = new Notification({ title, body, actions });
  n.on('click', () => focusAgent(id));
  n.on('action', (_e, index) => answerApproval(id, index === 0));
  n.on('close', () => notifications.get(id) === n && notifications.delete(id));
  n.on('failed', (_e, err) => {
    console.warn('[avisos] notificação nativa falhou; usando osascript', err);
    nativeNotifications = false;
    notifications.delete(id);
    notifyViaScript(title, body);
  });
  notifications.set(id, n);
  n.show();
}

function notifyViaScript(title, body) {
  if (process.platform !== 'darwin') return;
  // Textos vão como argumentos (argv), nunca dentro do script.
  const script = 'on run argv\ndisplay notification (item 2 of argv) with title (item 1 of argv)\nend run';
  execFile('osascript', ['-e', script, title, body], (err) => err && console.warn('[avisos] osascript falhou', err.message));
}

const TASKS_KEPT = 12;

function onHook(agentId, rawEvent) {
  const agent = findAgent(agentId);
  if (!agent || !running.has(agentId)) return;
  const codex = providerOf(agent) === 'codex';
  const event = codex ? providers.normalizeCodexEvent(rawEvent) : rawEvent;
  // No Codex, as outras sessões que aparecem nos hooks podem ser de subagentes.
  if (!codex || event.hook_event_name === 'SessionStart' || event.hook_event_name === 'UserPromptSubmit') {
    rememberSession(agent, event.session_id);
    if (codex && typeof event.transcript_path === 'string') sessionFiles.set(event.session_id, event.transcript_path);
  }
  // "Waiting for your input" comes by itself when nobody does anything.
  if (event.hook_event_name !== 'Notification' || !/waiting for your input/i.test(event.message || '')) idle.touch(agentId);
  checkBackground(agent);
  // /clear digitado no terminal (o botão já cuidou disso; sem rótulo, não faz nada).
  if (event.hook_event_name === 'SessionStart' && event.source === 'clear') currentTaskToCard(agent);
  trackTeamState(agentId, event);
  trackWorkRepo(agent, event);
  trackTouched(agent, event);
  // Subagente terminou (inclusive parado pela interface, se o Claude disparar o hook nesse caso).
  if (event.hook_event_name === 'SubagentStop' && background.close(agentId, event.agent_id)) sendBackground(agentId);

  if (event.hook_event_name === 'UserPromptSubmit' && typeof event.prompt === 'string') {
    const text = event.prompt.trim();
    // Comandos (/clear) e avisos do sistema (<task-notification>...) não são tarefas.
    if (text && !text.startsWith('/') && !text.startsWith('<')) {
      const firstLine = text.split('\n').find((l) => l.trim()) || text;
      const short = firstLine.length > 140 ? firstLine.slice(0, 137).trimEnd() + '…' : firstLine;
      agent.tasks = [{ ...describePrompt(text), text: short, at: new Date().toISOString() }, ...(agent.tasks || [])].slice(
        0,
        TASKS_KEPT,
      );
      saveAgents();
    }
  }

  const next = describeHook(event);
  if (next) setActivity(agentId, next);

  trackRuns(agent, event);
  if (event.hook_event_name === 'UserPromptSubmit' && !event.agent_id) takeCheckpoint(agent, event.prompt);

  switch (event.hook_event_name) {
    case 'Notification':
      // O "waiting for your input" de quando fica parado repete o Stop, que já avisou.
      if (!/waiting for your input/i.test(event.message || '')) {
        const kind = /permiss|permission|approv/i.test(event.message || '') ? 'approval' : 'question';
        requestAttention(agent, { kind, urgent: true, body: `${next.emoji} ${next.text}` });
        // Você já estava olhando para ele: nem chega a ficar "Chamando você".
        if (!attention.has(agentId)) markSeen(agentId);
      }
      break;
    case 'Stop': {
      const last = agent.tasks?.[0]?.text;
      requestAttention(agent, { kind: 'reply', urgent: false, body: last ? t('notify.finished', { task: last }) : `${next.emoji} ${next.text}` });
      break;
    }
    case 'UserPromptSubmit':
    case 'PreToolUse':
    case 'SessionStart':
      clearAttention(agentId); // voltou a trabalhar
      break;
  }
}

// ---------- Equipe: agentes vendo e chamando uns aos outros (MCP) ----------

const readyAgents = new Set(); // o Claude já subiu (o SessionStart chegou)
const readyWaiters = new Map(); // agentId -> [resolve]
const waitingForUser = new Set(); // parado numa aprovação ou pergunta: um Enter responderia a ela
const delegatedNow = new Set(); // o último pedido veio de outro agente
const openTurns = new Map(); // agentId -> hora do último hook, enquanto ele trabalha num pedido
const draftUntil = new Map(); // agentId -> até quando considerar que há texto seu no campo
const lastTool = new Map(); // agentId -> { tool, detail }: a última ferramenta que ele chamou

// O que a ferramenta vai fazer, em uma linha: o comando, o arquivo, o endereço.
function toolSummary(tool, input = {}) {
  const pickText = (...keys) => keys.map((k) => input?.[k]).find((v) => typeof v === 'string' && v.trim()) || '';
  let detail = pickText('command', 'file_path', 'notebook_path', 'url', 'pattern', 'query', 'description', 'prompt');
  if (!detail && input && typeof input === 'object') detail = JSON.stringify(input);
  return { tool: String(tool || ''), detail: String(detail).slice(0, 2000) };
}

const READY_TIMEOUT_MS = 45000;
const AFTER_READY_MS = 1500; // o SessionStart chega um pouco antes de o campo aceitar texto
const AFTER_PASTE_MS = 500; // Enter colado na colagem viraria uma linha nova
const AFTER_PASTE_MAX_MS = 5000; // texto longo leva mais tempo para o terminal processar
const pasteWait = (message) => Math.min(AFTER_PASTE_MS + message.length / 10, AFTER_PASTE_MAX_MS);
const DELEGATION_MARK = '[Mini Office]';
const ASKS_USER = new Set(['AskUserQuestion', 'ExitPlanMode']);

function agentGone(id) {
  idle.gone(id);
  for (const run of runs.drop(id)) runEnded(id, run, 'stopped');
  resetStuck(id);
  leaving.delete(id);
  readyAgents.delete(id);
  waitingForUser.delete(id);
  delegatedNow.delete(id);
  openTurns.delete(id);
  draftUntil.delete(id);
  lastTool.delete(id);
  for (const resolve of readyWaiters.get(id) || []) resolve(false);
  readyWaiters.delete(id);
}

function markReady(id) {
  readyAgents.add(id);
  for (const resolve of readyWaiters.get(id) || []) resolve(true);
  readyWaiters.delete(id);
}

function trackTeamState(id, event) {
  if (openTurns.has(id)) openTurns.set(id, Date.now());
  if (['SessionStart', 'UserPromptSubmit', 'Stop'].includes(event.hook_event_name)) resetStuck(id);
  else if (stuck.get(id) === 'slow' && !event.agent_id) setStuck(id, null); // voltou a dar sinal
  switch (event.hook_event_name) {
    case 'SessionStart':
      openTurns.delete(id);
      markReady(id);
      waitingForUser.delete(id);
      break;
    case 'UserPromptSubmit': {
      openTurns.set(id, Date.now());
      waitingForUser.delete(id);
      // Só conta como tarefa de outro agente o que começa com a marca (é assim que sendTask manda).
      // Um aviso que só cita a marca no meio, como o da Central listando cards, conta como pedido seu.
      const prompt = String(event.prompt || '').trimStart();
      if (prompt.startsWith(DELEGATION_MARK)) delegatedNow.add(id);
      else if (!prompt.startsWith('<')) delegatedNow.delete(id); // pedido seu
      break;
    }
    case 'Notification':
      if (!/waiting for your input/i.test(event.message || '')) waitingForUser.add(id);
      break;
    case 'PreToolUse':
      if (event.agent_id) break; // subagente: não diz nada sobre o campo principal
      // Se pedir aprovação, é desta ferramenta: o celular mostra o que vai rodar.
      lastTool.set(id, toolSummary(event.tool_name, event.tool_input));
      noteToolRepeat(id, lastTool.get(id));
      if (ASKS_USER.has(event.tool_name)) waitingForUser.add(id);
      else waitingForUser.delete(id);
      break;
    case 'Stop':
      openTurns.delete(id);
      waitingForUser.delete(id);
      break;
  }
}

// ---------- Alerta de travado ----------
// 'loop': chamou a mesma ferramenta com o mesmo comando várias vezes seguidas.
// 'slow': um pedido aberto, sem nenhum hook há muito tempo, e a tela ainda mostra que está trabalhando.

const stuck = new Map(); // agentId -> 'loop' | 'slow'
const toolRepeat = new Map(); // agentId -> { sig, count }
const STUCK_REPEAT = 5;
const STUCK_SLOW_MS = 20 * 60 * 1000;
const WORKING_ON_SCREEN = /esc to interrupt/i;

function setStuck(id, kind) {
  if ((stuck.get(id) || null) === kind) return;
  if (kind) stuck.set(id, kind);
  else stuck.delete(id);
  send('agent:stuck', id, kind);
  const agent = findAgent(id);
  if (!kind || !agent || windowFocused() || Date.now() < quietUntil || !settings.notifications) return;
  notify(id, agent.name, t(`stuck.notify.${kind}`));
}

function resetStuck(id) {
  toolRepeat.delete(id);
  setStuck(id, null);
}

function noteToolRepeat(id, summary) {
  const sig = `${summary.tool}\0${summary.detail}`;
  const prev = toolRepeat.get(id);
  const count = prev?.sig === sig ? prev.count + 1 : 1;
  toolRepeat.set(id, { sig, count });
  setStuck(id, count >= STUCK_REPEAT ? 'loop' : null);
}

setInterval(() => {
  const now = Date.now();
  for (const [id, last] of openTurns) {
    if (stuck.has(id) || !running.has(id) || waitingForUser.has(id) || now - last < STUCK_SLOW_MS) continue;
    if (WORKING_ON_SCREEN.test(screens.text(id))) setStuck(id, 'slow');
  }
}, 60000).unref?.();

ipcMain.handle('agents:stuck', () => Object.fromEntries(stuck));

// ---------- Aprovar ou negar sem abrir a conversa ----------

// Escolhe a opção n do menu aberto: setas até ela, confere na tela e só então Enter.
// text: a resposta digitada na opção livre ("Type something else"). Na múltipla escolha,
// digitar já marca a opção, e quem envia é o Submit.
async function chooseMenuOption(id, n, text = '') {
  const proc = running.get(id);
  if (!proc) return { error: 'notRunning' };
  await screens.settled(id);
  const menu = screens.menu(id);
  if (!menu) return { error: 'noMenu' };
  const option = menu.options.find((o) => o.n === n);
  const typed = String(text).replace(/[\x00-\x1f\x7f-\x9f]+/g, ' ').trim();
  if (!option || (typed && !option.other)) return { error: 'noOption' };
  const keys = keysTo(menu, n);
  if (keys) {
    proc.write(keys);
    await sleep(MENU_STEP_MS + 40 * Math.abs(n - menu.selected));
    await screens.settled(id);
    if (screens.menu(id)?.selected !== n || running.get(id) !== proc) return { error: 'menuMoved' };
  }
  if (typed) {
    proc.write(typed);
    await sleep(pasteWait(typed));
    if (running.get(id) !== proc) return { error: 'notRunning' };
  }
  if (!typed || option.checked === undefined) proc.write('\r');
  markSeen(id);
  return { ok: true };
}

// Aprovar = a primeira opção "Yes"; negar = a opção "No" (no Claude é a do Esc, que para e
// espera você dizer o que fazer). Só vale para pedido de aprovação, não para pergunta.
async function answerApproval(id, allow) {
  if (!running.has(id)) return { error: 'notRunning' };
  if (attention.get(id) !== 'approval' && !waitingForUser.has(id)) return { error: 'noMenu' };
  await screens.settled(id);
  const menu = screens.menu(id);
  const yes = menu?.options.find((o) => /^yes\b/i.test(o.label));
  if (!menu || !yes) return { error: 'noMenu' };
  if (allow) return chooseMenuOption(id, yes.n);
  const no = [...menu.options].reverse().find((o) => /^no\b/i.test(o.label));
  if (no) return chooseMenuOption(id, no.n);
  running.get(id)?.write('\x1b');
  markSeen(id);
  return { ok: true };
}

ipcMain.handle('agents:answer', (_e, id, allow) => answerApproval(String(id), !!allow));
ipcMain.handle('agents:pendingTool', (_e, id) => (running.has(id) ? lastTool.get(id) || null : null));

function waitUntilReady(id) {
  if (readyAgents.has(id)) return Promise.resolve(true);
  return new Promise((resolve) => {
    const finish = (ready) => {
      clearTimeout(timer);
      resolve(ready);
    };
    const timer = setTimeout(() => {
      readyWaiters.set(id, (readyWaiters.get(id) || []).filter((f) => f !== finish));
      resolve(false);
    }, READY_TIMEOUT_MS);
    readyWaiters.set(id, [...(readyWaiters.get(id) || []), finish]);
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The window reopens conversations a few at a time (restore queue): it waits for each one to be
// ready, to stop, or for ms to pass. Resolves true when it is ready.
ipcMain.handle('agents:waitReady', async (_e, id, ms) => {
  const limit = Math.min(60000, Math.max(1000, Number(ms) || 10000));
  if (readyAgents.has(id)) return true;
  let poll;
  const gone = new Promise((resolve) => {
    const started = Date.now();
    poll = setInterval(() => {
      if (!running.has(id) || Date.now() - started > limit) resolve(false);
    }, 300);
  });
  try {
    return await Promise.race([waitUntilReady(id), gone]);
  } finally {
    clearInterval(poll);
  }
});

// O texto vai como colagem. Tira os caracteres de controle para ele não conseguir
// encerrar a colagem e virar comando no terminal.
const cleanTask = (text) => String(text || '').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '').trim();

const officeName = (cwd) => offices[cwd]?.name || path.basename(cwd);

const visibleTo = (me) => agents.filter((a) => a.id !== me.id && (settings.agentVisibility !== 'office' || a.cwd === me.cwd));

function teamMember(a) {
  const on = running.has(a.id);
  return {
    id: a.id,
    name: a.name,
    profession: professionOf(a),
    office: officeName(a.cwd),
    folder: a.cwd,
    tool: providerOf(a),
    model: a.model || 'default',
    effort: a.effort || 'default',
    status: on ? 'in_the_office' : 'out_of_office',
    doingNow: on ? activity.get(a.id)?.text || '' : '',
    currentTask: a.task || null,
    instructions: (a.instructions || '').slice(0, 300),
    recentTasks: (a.tasks || []).filter((x) => !String(x.text).startsWith('<')).slice(0, 3).map((x) => x.text),
    tokensToday: agentUsage(a).today.tokens,
  };
}

async function sendTask(sender, targetId, rawTask, wantsReply = true) {
  const task = cleanTask(rawTask);
  if (!task) throw new Error('The task is empty.');
  // Limite de profundidade: evita agentes passando tarefas uns para os outros sem parar.
  if (delegatedNow.has(sender.id)) {
    throw new Error('This task came from another agent, so you cannot pass it on. Do it yourself, or tell the user who should do it.');
  }
  const target = visibleTo(sender).find((a) => a.id === targetId);
  if (!target) throw new Error('No agent with this id is visible to you. Use list_agents to get the ids.');

  // An extension can follow the task (the Tasks extension shows it as a card in the colleague's column).
  const message = t('delegate.message', { mark: DELEGATION_MARK, name: sender.name, task });
  const followed = delegateHook({ sender, target, task });
  const run = runs.add(target.id, { message, cwd: target.cwd, replyTo: wantsReply ? sender.id : null, task, ...followed });
  const { error, wasRunning } = await deliverToAgent(target, message);
  if (error) {
    runs.remove(target.id, run);
    emitRun(target.id, run, 'failed');
  }
  if (error === 'folderMissing') {
    throw new Error(`The folder of ${target.name} no longer exists (${target.cwd}), so it cannot work. The task was NOT delivered. Tell the user.`);
  }
  if (error === 'notReady') {
    throw new Error(`${target.name} did not get ready in time (it may be waiting on a startup prompt). The task was NOT delivered. Tell the user.`);
  }
  if (error === 'waiting') {
    throw new Error(`${target.name} is waiting for the user to answer something. The task was NOT delivered. Tell the user.`);
  }
  if (error === 'left') throw new Error(`${target.name} left the office. The task was NOT delivered.`);
  const started = wasRunning ? '' : ' (it was out of the office, so a new session was started)';
  const reply = wantsReply
    ? ` When ${target.name} finishes, you will get a message starting with ${REPLY_MARK} with their answer. Until then, go on with other work or end your turn.`
    : ' You will not get a reply.';
  const onBoard = followed.owner ? ' and shows as a card on the board' : '';
  return `Delivered to ${target.name}${started}. It starts right away${onBoard}.${reply} Tell the user you passed this on to ${target.name}.`;
}

// ---------- Execuções acompanhadas (card e resposta do send_task) ----------

const runs = createRuns();
const REPLY_MARK = '[Mini Office reply]';
const replies = []; // { to, from, task, text, at }: respostas esperando quem pediu ficar livre
const REPLY_DROP_MS = 60 * 60 * 1000; // quem pediu não voltou ao escritório em 1 h: desiste
const REPLY_READ_DELAY_MS = 1500; // o Stop chega antes de o histórico ter a última resposta

// A run an extension follows (owner): it hears each state of it ('run' event).
// state: 'running', 'waiting', 'review' (done), 'stopped' (the session ended) or 'failed' (not delivered).
function emitRun(agentId, run, state, extra = {}) {
  if (!run?.owner) return;
  extensionHost?.emit('run', { owner: run.owner, agentId, meta: run.meta, state, ...extra });
}

function trackRuns(agent, event) {
  if (event.agent_id) return; // subagente
  const id = agent.id;
  switch (event.hook_event_name) {
    case 'UserPromptSubmit': {
      const run = runs.prompt(id, event.prompt);
      if (run) emitRun(id, run, 'running');
      break;
    }
    case 'Notification':
      if (!/waiting for your input/i.test(event.message || '')) {
        const run = runs.waiting(id, true);
        if (run) emitRun(id, run, 'waiting');
      }
      break;
    case 'PreToolUse': {
      const run = ASKS_USER.has(event.tool_name) ? runs.waiting(id, true) : runs.waiting(id, false);
      if (run) emitRun(id, run, run.state);
      break;
    }
    case 'Stop': {
      const run = runs.stop(id);
      if (run) runEnded(id, run, 'review', event.last_assistant_message);
      break;
    }
  }
}

// A execução acabou: 'review' (terminou) ou 'stopped' (a sessão acabou antes).
function runEnded(agentId, run, state, lastMessage) {
  if (run.onEnd) run.onEnd(state, lastMessage);
  const ender = findAgent(agentId);
  // Tokens gastos entre o pedido entrar e acabar, na sessão atual do agente.
  const file = ender && sessionFileOf(ender);
  const spent = run.startedAt && file ? tokens.sum(tokens.readUsage(file), run.startedAt - 1000).tokens : null;
  emitRun(agentId, run, state, { tokens: spent || null, lastMessage: typeof lastMessage === 'string' ? lastMessage : '' });
  if (!run.replyTo) return;
  const agent = findAgent(agentId);
  const name = agent?.name || '?';
  if (state !== 'review') {
    replies.push({ to: run.replyTo, text: t('delegate.replyStopped', { mark: REPLY_MARK, name, task: clip(run.task, 300) }), at: Date.now() });
    return;
  }
  setTimeout(() => {
    const said = typeof lastMessage === 'string' && lastMessage.trim() ? lastMessage : agent ? lastAssistantText(sessionFileOf(agent)) : '';
    replies.push({
      to: run.replyTo,
      text: t('delegate.reply', { mark: REPLY_MARK, name, task: clip(run.task, 300), reply: clip(said) || t('delegate.replyEmpty') }),
      at: Date.now(),
    });
  }, REPLY_READ_DELAY_MS);
}

// Entrega as respostas quando quem pediu está livre (sem pedido em andamento, sem
// pergunta sua aberta, sem rascunho seu no campo).
let deliveringReply = false;
async function deliverReplies() {
  if (deliveringReply || !replies.length) return;
  deliveringReply = true;
  try {
    for (const reply of [...replies]) {
      const target = findAgent(reply.to);
      if (!target || Date.now() - reply.at > REPLY_DROP_MS) {
        replies.splice(replies.indexOf(reply), 1);
        continue;
      }
      if (!running.has(target.id) || !freeForRecurring(target.id)) continue;
      deliveringTo.add(target.id);
      try {
        const { error } = await deliverToAgent(target, cleanTask(reply.text));
        if (!error) {
          openTurns.set(target.id, Date.now());
          replies.splice(replies.indexOf(reply), 1);
        }
      } finally {
        deliveringTo.delete(target.id);
      }
    }
  } finally {
    deliveringReply = false;
  }
}

// Entrega o texto como um pedido no campo do agente, iniciando-o se estiver fora.
// Retorna { wasRunning } ou { error: 'folderMissing' | 'notReady' | 'waiting' | 'left' }.
async function deliverToAgent(target, message) {
  if (folderMissing(target.cwd)) return { error: 'folderMissing' };
  const wasRunning = running.has(target.id);
  if (!wasRunning) sendMain('agent:autostart', target.id); // a interface cria o terminal e inicia
  if (!(await waitUntilReady(target.id))) return { error: 'notReady' };
  if (!wasRunning) await sleep(AFTER_READY_MS);
  if (waitingForUser.has(target.id)) return { error: 'waiting' };
  const proc = running.get(target.id);
  if (!proc) return { error: 'left' };
  proc.write(`\x1b[200~${message}\x1b[201~`);
  await sleep(pasteWait(message));
  if (running.get(target.id) !== proc) return { error: 'left' };
  proc.write('\r');
  customTurnStarted(target.id, message);
  return { wasRunning };
}

// ---------- Services for extensions ----------
// Running a command in a folder and asking an agent for something, as extensions see them
// (ctx.shell.run and ctx.agents.ask). The host itself is in extensions.js.

const COMMAND_TIMEOUT_MS = 30 * 60 * 1000;
const ASK_BUSY_WAIT_MS = 2 * 60 * 1000;

// Runs the command in the office folder with the login shell's PATH and keeps the output.
// On cancel or timeout the whole process group goes (the command may have started others).
async function runCommand(cwd, command, { env = {}, signal, timeoutMs = COMMAND_TIMEOUT_MS } = {}) {
  if (folderMissing(cwd)) return { code: -1, output: t('command.folderMissing') };
  const base = await toolEnv();
  const win32 = process.platform === 'win32';
  const file = win32 ? process.env.ComSpec || 'cmd.exe' : platform.defaultShell(base);
  const args = win32 ? ['/d', '/s', '/c', command] : ['-lc', command];
  return new Promise((resolve) => {
    let output = '';
    let child;
    try {
      child = spawn(file, args, { cwd, env: { ...base, ...env }, detached: !win32, windowsHide: true });
    } catch (err) {
      return resolve({ code: -1, output: String(err.message || err) });
    }
    const keep = (chunk) => {
      output += chunk.toString('utf8');
      if (output.length > 200000) output = output.slice(-100000);
    };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    const kill = () => {
      try {
        if (win32) execFile('taskkill', ['/pid', String(child.pid), '/t', '/f'], () => {});
        else process.kill(-child.pid, 'SIGTERM');
      } catch {}
    };
    const timer = setTimeout(() => {
      output += `\n${t('command.timeout', { min: Math.round(timeoutMs / 60000) })}`;
      kill();
    }, timeoutMs);
    signal?.addEventListener('abort', kill, { once: true });
    child.once('error', (err) => {
      clearTimeout(timer);
      resolve({ code: -1, output: `${output}${err.message}` });
    });
    child.once('close', (code, sig) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', kill);
      resolve({ code: code ?? (sig ? 128 : -1), output });
    });
  });
}

// Hands the prompt to the agent (starting it if it is out) and waits for it to finish.
// The answer is the agent's last message.
async function askAgent(agentId, rawPrompt, { signal } = {}) {
  const target = findAgent(agentId);
  const message = cleanTask(rawPrompt);
  if (!target) return { error: 'noAgent', output: t('ask.noAgent') };
  const since = Date.now();
  while (deliveringTo.has(target.id)) {
    if (signal?.aborted) return { error: 'cancelled' };
    if (Date.now() - since > ASK_BUSY_WAIT_MS) return { error: 'busy', output: t('ask.busy', { name: target.name }) };
    await sleep(1000);
  }
  if (waitingForUser.has(target.id)) return { error: 'waiting', output: t('ask.waiting', { name: target.name }) };
  let finish;
  const done = new Promise((resolve) => (finish = resolve));
  const run = runs.add(target.id, {
    message,
    cwd: target.cwd,
    task: message,
    onEnd: (state, lastMessage) => {
      if (state !== 'review') return finish({ error: 'stopped', output: t('ask.stopped', { name: target.name }) });
      setTimeout(() => {
        const said = typeof lastMessage === 'string' && lastMessage.trim() ? lastMessage : lastAssistantText(sessionFileOf(target));
        finish({ output: said || '' });
      }, REPLY_READ_DELAY_MS);
    },
  });
  deliveringTo.add(target.id);
  let error;
  try {
    ({ error } = await deliverToAgent(target, message));
  } finally {
    deliveringTo.delete(target.id);
  }
  if (error) {
    runs.remove(target.id, run);
    return { error, output: t(`board.startError.${error}`, { name: target.name }) };
  }
  openTurns.set(target.id, Date.now());
  const onAbort = () => {
    runs.remove(target.id, run);
    finish({ error: 'cancelled' });
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  const result = await done;
  signal?.removeEventListener('abort', onAbort);
  return result;
}

const publicAgentInfo = (a) => ({ id: a.id, name: a.name, cwd: a.cwd, running: running.has(a.id), provider: providerOf(a), task: a.task || null });
const officeInfo = (cwd) => ({ cwd, name: offices[cwd]?.name || path.basename(cwd), description: offices[cwd]?.description || '' });

// ---------- What extensions register in the app ----------
// MCP tools for the agents, search providers, a hook on tasks passed between agents, and
// handlers for the phone. Each one goes away when its extension stops (ext.disposers).
const mcpExtTools = []; // { ext, name, description, inputSchema, run(caller, args), readOnly? }
const searchProviders = []; // { ext, fn(query, limit) -> hits }
const delegateHooks = []; // { ext, fn({ sender, target, task }) -> meta | null }
const phoneHandlers = new Map(); // extension id -> Map(name -> fn), from ctx.remote.handle

function register(ext, list, item) {
  list.push(item);
  ext.disposers.push(() => {
    const i = list.indexOf(item);
    if (i >= 0) list.splice(i, 1);
  });
}

// A task passed between agents: the first extension that follows it owns the run.
function delegateHook(info) {
  for (const hook of delegateHooks) {
    if (!extensionHost.availableIn(hook.ext, info.target.cwd)) continue;
    try {
      const meta = hook.fn({ sender: publicAgentInfo(info.sender), target: publicAgentInfo(info.target), task: info.task });
      if (meta) return { owner: hook.ext, meta };
    } catch (err) {
      console.warn(`[ext:${hook.ext}] delegate`, err.message);
    }
  }
  return {};
}

// The phone page talks to an extension: ctx.remote.handle handlers first, then the window's
// (ctx.handle), so a phone screen can use the same calls as the window part.
async function callPhoneExt(id, name, args) {
  const own = phoneHandlers.get(id)?.get(name);
  const ext = extensionHost?.get(id);
  if (!ext?.active) return { error: 'extOff' };
  if (!own && !ext.handlers?.has(name)) return { error: 'notFound' };
  try {
    const value = own ? await own(...args) : await extensionHost.invoke(id, name, args);
    return { value: value === undefined ? null : value };
  } catch (err) {
    console.warn(`[ext:${id}] phone ${name}`, err.message);
    return { error: 'failed', detail: String(err.message || '').slice(0, 300) };
  }
}

// Something an extension tells its screens: the window, and the phone when one is connected.
function phoneExtEvent(id, topic, payload) {
  remoteBroadcast('ext', { id, topic: String(topic), payload: payload ?? null });
}

// A request from an extension to an agent (a card started on the board). The run is followed:
// the extension hears its states through the 'run' event, with the meta it passed.
async function deliverForExtension(extId, agentId, rawMessage, { meta } = {}) {
  const target = findAgent(agentId);
  if (!target) return { error: 'left' };
  const message = cleanTask(rawMessage);
  if (!message) return { error: 'failed' };
  deliveringTo.add(target.id);
  try {
    const run = runs.add(target.id, { message, cwd: target.cwd, owner: extId, meta });
    const { error } = await deliverToAgent(target, message);
    if (error) {
      runs.remove(target.id, run);
      return { error };
    }
    // The request hook is still on the way; until then nothing else goes in.
    openTurns.set(target.id, Date.now());
    return { error: null };
  } finally {
    deliveringTo.delete(target.id);
  }
}

// Boards the app kept before the Tasks extension: it copies them, then the app lets go.
const legacyTasks = {
  boards: () => boards,
  readDetails: (id) => store.readDetails(id),
  officeSettings: () => {
    const out = {};
    for (const [cwd, office] of Object.entries(offices)) {
      if (office.autoQueue || office.jira) out[cwd] = { ...(office.autoQueue ? { autoQueue: true } : {}), ...(office.jira ? { jira: office.jira } : {}) };
    }
    return out;
  },
  jiraFile: null, // set once dataDir is known
  finish: () => {
    for (const cards of Object.values(boards)) for (const card of cards) if (card.hasDetails) store.writeDetails(card.id, '');
    boards = {};
    for (const office of Object.values(offices)) {
      delete office.autoQueue;
      delete office.jira;
    }
    if (legacyTasks.jiraFile) fs.rmSync(legacyTasks.jiraFile, { force: true });
    saveAgents();
  },
};

// Notes the app kept before the Notes extension: it copies them, then the app lets go.
const legacyNotes = {
  notes: () => projectNotes,
  access: () => settings.notesAccess,
  finish: () => {
    projectNotes = {};
    saveAgents();
    if ('notesAccess' in settings) {
      delete settings.notesAccess;
      saveSettings();
    }
  },
};
// The phone access the app had before the Remote extension: it keeps the same pairing (token and
// id) and the phones' notifications, then the app lets go.
const legacyRemote = {
  enabled: () => settings.remoteEnabled === true,
  credentials: () => {
    try {
      return JSON.parse(fs.readFileSync(path.join(dataDir, 'remote.json'), 'utf8'));
    } catch {
      return null;
    }
  },
  pushFile: () => path.join(dataDir, 'push.json'),
  finish: () => {
    fs.rmSync(path.join(dataDir, 'remote.json'), { force: true });
    fs.rmSync(path.join(dataDir, 'push.json'), { force: true });
    if ('remoteEnabled' in settings) {
      delete settings.remoteEnabled;
      saveSettings();
    }
  },
};
const LEGACY = { tasks: legacyTasks, notes: legacyNotes, artifacts: { indexFile: () => path.join(dataDir, 'artifacts.json') }, remote: legacyRemote };

// What every extension gets in ctx besides the basics from extensions.js.
function extensionServices(ext) {
  return {
    appVersion: app.getVersion(),
    send: (channel, payload) => {
      for (const w of windows.values()) sendTo(w.id, 'ext:event', ext.id, String(channel), payload);
      phoneExtEvent(ext.id, channel, payload);
    },
    agents: {
      list: (cwd) => agents.filter((a) => !cwd || a.cwd === cwd).map(publicAgentInfo),
      get: (id) => {
        const a = findAgent(id);
        return a ? publicAgentInfo(a) : null;
      },
      ask: askAgent,
      // Hands a request to the agent and follows it (see deliverForExtension).
      deliver: (agentId, message, opts) => deliverForExtension(ext.id, agentId, message, opts),
      // { running, ready, leaving, free }: free = not busy with you (no request going, no
      // question open, nothing being typed), so the app can hand it something.
      state: (id) => {
        const a = findAgent(id);
        if (!a) return null;
        return { running: running.has(id), ready: readyAgents.has(id), leaving: leaving.has(id), free: freeForRecurring(id) };
      },
      // The agent's last answer in its conversation.
      lastReply: (id) => {
        const a = findAgent(id);
        return a ? lastAssistantText(sessionFileOf(a)) : '';
      },
      // A task passed between agents (send_task): return meta to follow its run, or null.
      onDelegate: (fn) => register(ext, delegateHooks, { ext: ext.id, fn }),
      // The agent's folder for the pages it makes (in its session's extra folders), and the
      // folder of the files sent from the phone.
      artifactsDir: (id) => ensureArtifactsDir({ id: String(id) }),
      artifactsRoot: () => path.join(dataDir, 'artifacts'),
      uploadsDir: (id) => path.join(dataDir, 'uploads', String(id)),
      // The agent's Claude Code session files (.jsonl), oldest session first.
      claudeSessionFiles: (id) => {
        const a = findAgent(id);
        return a && providerOf(a) === 'claude' ? agentSessionFiles(a) : [];
      },

      // Controlling an agent, the same way the phone does (remoteApi). Each one returns
      // { ok } or { error } (null when there is no such agent).
      // start: opens it (resume: the last conversation); stop: ends it.
      start: (id, { resume = false } = {}) => remoteApi().start(String(id), !!resume),
      stop: (id) => (findAgent(id) ? remoteApi().stop(String(id)) : null),
      // Answers the permission request it shows (allow true/false); resolves to an error text or null.
      answer: (id, allow) => answerApproval(String(id), !!allow),
      // Picks option n (1, 2...) of the menu on its screen (checks the screen before Enter).
      choose: (id, n) => (findAgent(id) ? remoteApi().choose(String(id), Number(n)) : null),
      // Keys on its terminal: { key: 'enter' | 'esc' | 'up' | 'down' | 'left' | 'right' | 'tab' |
      // 'shiftTab' | 'ctrlC' | 'backspace' } or { text } (typed, no Enter at the end).
      keys: (id, input) => (findAgent(id) ? remoteApi().keys(String(id), input || {}) : null),
      // What its terminal shows now: { running, text (the last `lines` lines, 80 by default),
      // menu (open options, or null), tool (the permission it asks for), waiting (answered and
      // waits for you), attention ('reply' | 'approval' | 'question' | null) }.
      screen: async (id, { lines = 80 } = {}) => {
        const a = findAgent(id);
        if (!a) return null;
        const on = running.has(a.id);
        if (on) await screens.settled(a.id);
        // The whole copy (empty rows under the cursor drop off), then the last lines of it.
        const shown = screens.text(a.id)?.lines || [];
        return {
          running: on,
          text: shown.slice(-Math.max(1, Math.min(300, Number(lines) || 80))).join('\n'),
          menu: on ? screens.menu(a.id) : null,
          tool: on ? lastTool.get(a.id) || null : null,
          waiting: waitingForUser.has(a.id),
          attention: attention.get(a.id) || null,
        };
      },
      // Live state of the agents, as the phone sees it: { id, name, profession, cwd, office, provider,
      // model, effort, appearance, running, activity, attention, waiting, menu, task, background }.
      live: (cwd) => agents.filter((a) => !cwd || a.cwd === cwd).map(remoteAgent),
      // One agent as the phone's agent screen sees it: { agent (as live), screen, menu, tool, tasks,
      // chat, usage, canResume }.
      detail: (id) => remoteApi().agent(String(id)),
      // The agent's profile: { name, cwd, office, profession, instructions, appearance, provider,
      // model, effort, command, parked }.
      profile: (id) => remoteApi().profile(String(id)),
      // Changes some fields of the profile (name, profession, instructions, provider, model,
      // effort, command, appearance). A change that needs it restarts the agent if it is working:
      // { ok, restarted }.
      update: async (id, patch = {}) => {
        const current = remoteApi().profile(String(id));
        if (!current) return null;
        return remoteApi().update(String(id), { ...current, ...(patch && typeof patch === 'object' ? patch : {}) });
      },
      // Hires an agent in an office that exists ({ cwd, name, profession, instructions, provider,
      // model, effort, command, appearance? }); it starts working like one hired in the app: { ok, id }.
      create: (fields) => remoteApi().create(fields && typeof fields === 'object' ? fields : {}),
      // What the profile accepts: { offices, providers, models: { claude, codex }, efforts, defaults }.
      options: () => remoteApi().form(),
      // Tokens of the agent's conversations (today, the session, by day...).
      tokens: (id) => {
        const a = findAgent(id);
        return a ? agentUsage(a) : null;
      },
    },
    // The accounts' usage the app shows at the bottom (5-hour and weekly windows of each Claude and
    // Codex account): { [account]: { provider, status, label, email, plan, windows, updatedAt } }.
    usage: {
      accounts: () => JSON.parse(JSON.stringify(usageState)),
      onChange: (fn) => register(ext, usageHooks, { ext: ext.id, fn }),
    },
    // The time clock (kept by the window, 70 days): milliseconds worked per day.
    clock: {
      days: (agentId) => {
        const out = {};
        for (const [day, map] of Object.entries(uiState.clock || {})) if (map?.[agentId]) out[day] = map[agentId];
        return out;
      },
      workedInMonth: (agentId, month) => {
        const d = new Date();
        const m = month || `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
        return Object.entries(uiState.clock || {}).reduce((sum, [day, map]) => (day.startsWith(m) ? sum + (map?.[agentId] || 0) : sum), 0);
      },
    },
    // Local HTML pages shown in the window (artifact://, see pages.js): resolve the path an agent
    // gave, let the app serve it, and watch it (one file per key) to reload when it changes.
    pages: {
      resolve: (input, cwd) => pages.resolvePage(input, cwd, os.homedir()),
      allow: (file) => pages.allow(file),
      watch: (key, file, fn) => pages.watch(String(key), file, fn),
      unwatch: (key) => pages.unwatch(String(key)),
      fromUrl: (url) => pages.fromUrl(url),
    },
    me: () => ({ name: me.name || '' }),
    // Tools the agents get in the Mini Office MCP server. run(caller, args): caller is
    // { id, name, cwd, profession } of the agent; return text, or throw an Error with the message
    // for it. visible(caller) -> false hides the tool from that agent.
    mcp: { tool: (def) => register(ext, mcpExtTools, { ...def, ext: ext.id }) },
    // The history search: fn(query, limit) -> [{ kind, cwd, title, snippet, at, ... }].
    search: { provide: (fn) => register(ext, searchProviders, { ext: ext.id, fn }), fold: search.fold, snippet: search.snippet },
    // Calls the extension's phone screen (phone.js) makes with ext.call, and events for it
    // (ext.on on the phone). ctx.send reaches the phone too.
    remote: {
      handle: (name, fn) => {
        if (!phoneHandlers.has(ext.id)) phoneHandlers.set(ext.id, new Map());
        const own = phoneHandlers.get(ext.id);
        own.set(String(name), fn);
        ext.disposers.push(() => own.get(String(name)) === fn && own.delete(String(name)));
      },
      broadcast: (topic, payload) => phoneExtEvent(ext.id, topic, payload),
      // For the extension that carries the phone connection (Remote): it says how to reach the
      // phones ({ clients(), broadcast(event, data) }) and passes their requests to the app's API.
      serve: (link) => serveRemote(ext, link),
      // Desktop mode: a whole window of the app in a browser. allow: the calls to this extension
      // it may make. open(link, { browser, allow }) -> { id,
      // message(text), pressure(high), down(), resume(link, seen), close() }.
      desktop: {
        open: (link, opts) => {
          const w = openRemoteWindow(ext.id, link, opts);
          ext.disposers.push(() => w.close());
          return w;
        },
      },
      request: (method, pathname, body) => remoteDispatch(String(method), String(pathname), body),
      // The pixel avatar script the phone page draws the agents with.
      avatarScript: () => avatarScript(),
    },
    // Keep the computer awake while it is true (only with "Keep the computer awake" on).
    power: {
      keepAwake: (on) => {
        if (on) awakeRequests.add(ext.id);
        else awakeRequests.delete(ext.id);
        updateKeepAwake();
      },
    },
    // Secrets encrypted by the system (Keychain on Mac), as base64 text.
    secrets: {
      available: () => safeStorage.isEncryptionAvailable(),
      encrypt: (text) => safeStorage.encryptString(String(text)).toString('base64'),
      decrypt: (b64) => safeStorage.decryptString(Buffer.from(String(b64), 'base64')),
    },
    // Environment for command line tools (PATH with gh, git...), like the agents get.
    toolEnv: () => toolEnv(),
    ...(LEGACY[ext.id] ? { legacy: LEGACY[ext.id] } : {}),
    offices: {
      list: () => [...new Set([...officeOrder, ...agents.map((a) => a.cwd)])].map(officeInfo),
      get: officeInfo,
    },
    shell: {
      run: runCommand,
      reveal: (file) => shell.showItemInFolder(String(file)),
      openPath: (file) => shell.openPath(String(file)),
    },
    // System notification, only when the window is not in front (the window shows it already).
    notify: (title, body) => {
      if (windowFocused()) return;
      if (settings.notifications && Notification.isSupported()) new Notification({ title: String(title), body: String(body || '') }).show();
    },
  };
}

let extensionHost = null;
let extensionSources = null;
let extensionsReady = Promise.resolve(); // the first look at the official repo (the smoke test waits)
const EXT_REFRESH_MS = 6 * 60 * 60 * 1000;
const extensionsChanged = () => {
  send('ext:changed');
  remoteBroadcast('extensions'); // the phone reads its list of extensions again
};

// The app has no extensions of its own: the official ones come from their repo
// (MINI_OFFICE_EXTENSIONS_REPO points somewhere else, e.g. a local clone while developing them).
// They show as recommended and the user installs the ones they want, in <data>/extensions like any
// other. The smoke test installs them all.
async function startExtensions() {
  legacyTasks.jiraFile = path.join(dataDir, 'jira.json');
  extensionHost = createExtensionHost({
    userDir: path.join(dataDir, 'extensions'),
    stateFile: path.join(dataDir, 'extensions.json'),
    storageDir: path.join(dataDir, 'extension-data'),
    services: extensionServices,
    lang: () => i18n.current(),
    onChange: extensionsChanged,
    // npm packages of an extension (its package.json), in its own folder, before main.js starts.
    prepare: async (dir) => ensureDeps(dir, { env: await toolEnv() }),
  });
  extensionSources = createExtensionSources({
    host: extensionHost,
    cacheDir: path.join(dataDir, 'extension-repos'),
    stateFile: path.join(dataDir, 'extension-sources.json'),
    officialRepo: process.env.MINI_OFFICE_EXTENSIONS_REPO || OFFICIAL_REPO,
    autoInstall: !!SMOKE,
    env: () => toolEnv(),
    lang: () => i18n.current(),
    onChange: extensionsChanged, // also the phone: an update found, the check running or done
  });
  await extensionHost.start();
  const refresh = () =>
    extensionSources.refresh().then(async (r) => {
      for (const e of r.errors) console.warn('[extensions] repo:', e.url || '', e.error, e.detail || '');
      await installRemoteForOldUsers();
      return r;
    });
  extensionsReady = refresh();
  setInterval(refresh, EXT_REFRESH_MS);
}

// The phone access was in the app before the Remote extension: whoever had it on gets the
// extension installed, which takes over the same pairing (ctx.legacy) and turns the setting off.
async function installRemoteForOldUsers() {
  if (!legacyRemote.enabled() || extensionHost.get('remote')) return;
  const res = await extensionSources.installRecommended('remote');
  if (res.error) console.warn('[extensions] could not install Remote for the phone access:', res.error, res.detail || '');
}

const withSource = (e) => ({ ...e, source: extensionSources?.info(e.id) || null });

// Every installed extension with what the phone's Manage screen needs to turn it on and off,
// update and uninstall it (the side menu uses items, only the running ones). self: the
// one carrying the connection (Remote), which can only be updated from the phone.
// store: the look at the repos (busy while it runs, checkedAt when it last ran).
function phoneInstalledExtensions() {
  const store = extensionSources?.status() || {};
  return {
    installed: (extensionHost?.list() || []).map((e) => {
      const source = extensionSources?.info(e.id) || null;
      return {
        id: e.id,
        name: e.name,
        description: e.description,
        version: e.version,
        icon: e.icon,
        iconData: extIconData(e),
        phone: !!e.phone,
        valid: e.valid,
        enabled: e.enabled,
        active: e.active,
        error: e.error || null,
        builtIn: !!e.builtIn,
        official: !!source?.official,
        fromRepo: !!source,
        update: !!source?.update,
        self: e.id === remoteLink?.ext,
      };
    }),
    store: { busy: store.busy || null, checkedAt: store.checkedAt || null, error: store.error || null },
  };
}

// The extension's icon file as a data URL for the phone (it has no mo-ext://). Small ones only.
const EXT_ICON_TYPES = { svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };
function extIconData(e) {
  if (!e.iconFile) return null;
  const file = extensionHost?.fileFor(e.id, e.iconFile);
  const type = EXT_ICON_TYPES[path.extname(e.iconFile).slice(1).toLowerCase()];
  try {
    const data = file && type ? fs.readFileSync(file) : null;
    return data && data.length <= 64 * 1024 ? `data:${type};base64,${data.toString('base64')}` : null;
  } catch {
    return null;
  }
}

ipcMain.handle('ext:list', () => (extensionHost?.list() || []).map(withSource));
ipcMain.handle('ext:status', () => extensionSources?.status() || {});
ipcMain.handle('ext:repoPreview', (_e, input, branch) => extensionSources.preview(input, branch || ''));
ipcMain.handle('ext:repoInstall', (_e, input, subdirs, branch) => extensionSources.install(input, subdirs, branch || ''));
ipcMain.handle('ext:update', (_e, id) => extensionSources.update(id));
ipcMain.handle('ext:installRecommended', (_e, id) => extensionSources.installRecommended(String(id)));
ipcMain.handle('ext:branches', (_e, id) => extensionSources.branches(String(id)));
ipcMain.handle('ext:switchBranch', (_e, id, branch) => extensionSources.switchRef(String(id), String(branch || '')));
ipcMain.handle('ext:checkUpdates', () => extensionSources.refresh());
ipcMain.handle('ext:strings', (_e, id) => extensionHost?.strings(id) || {});
ipcMain.handle('ext:readme', (_e, id) => extensionHost?.readme(id) || '');
ipcMain.handle('ext:invoke', (_e, id, channel, args) => extensionHost.invoke(id, channel, args));
// An extension's window part calling what another extension exposes.
ipcMain.handle('ext:call', (_e, id, name, args) => extensionHost.callExposed(String(id), String(name), args));
ipcMain.handle('ext:setEnabled', (_e, id, on) => extensionHost.setEnabled(id, !!on));
ipcMain.handle('ext:setOption', (_e, id, place, on) => extensionHost.setOption(id, place, !!on));
ipcMain.handle('ext:setBar', (_e, id, bar) => extensionHost.setBar(id, String(bar)));
ipcMain.handle('ext:setProjects', (_e, id, projects) => extensionHost.setProjects(id, projects ?? null));
ipcMain.handle('ext:reload', (_e, id) => extensionHost.reload(id));
async function uninstallExtension(id) {
  const res = await extensionHost.uninstall(id);
  if (!res?.error) extensionSources.forget(id);
  return res;
}
ipcMain.handle('ext:uninstall', (_e, id) => uninstallExtension(id));
ipcMain.handle('ext:install', async (e) => {
  const result = await dialog.showOpenDialog(windowOf(e), { title: t('extensions.pickFolder'), properties: ['openDirectory'] });
  if (result.canceled || !result.filePaths[0]) return { canceled: true };
  return extensionHost.install(result.filePaths[0]);
});
ipcMain.on('ext:reveal', (_e, id) => {
  const dir = id ? extensionHost?.get(id)?.dir : path.join(dataDir, 'extensions');
  if (!dir) return;
  fs.mkdirSync(dir, { recursive: true });
  shell.openPath(dir);
});

// ---------- Outra CLI: estado deduzido pela saída do terminal ----------
// Sem hooks, o app imita os eventos: pronto quando a saída para depois de abrir, um
// pedido a cada Enter e terminou quando a saída fica quieta por um tempo.

const customState = new Map(); // agentId -> { lastOutput, turnAt }
const CUSTOM_READY_QUIET_MS = 2000;
const CUSTOM_DONE_QUIET_MS = 6000;

function customTurnStarted(id, prompt) {
  const st = customState.get(id);
  if (!st || !running.has(id)) return;
  st.turnAt = Date.now();
  onHook(id, { hook_event_name: 'UserPromptSubmit', prompt: String(prompt || '') });
}

setInterval(() => {
  const now = Date.now();
  for (const [id, st] of customState) {
    if (!running.has(id)) {
      customState.delete(id);
      continue;
    }
    const quiet = st.lastOutput && now - st.lastOutput;
    if (!readyAgents.has(id)) {
      if (quiet > CUSTOM_READY_QUIET_MS) onHook(id, { hook_event_name: 'SessionStart' });
    } else if (st.turnAt && quiet > CUSTOM_DONE_QUIET_MS && now - st.turnAt > CUSTOM_DONE_QUIET_MS) {
      st.turnAt = 0;
      onHook(id, { hook_event_name: 'Stop' });
    }
  }
}, 1000).unref?.();

function teamTools(me) {
  return [
    {
      name: 'list_agents',
      description:
        'List your colleagues in Mini Office, including the ones out of the office (they can still receive tasks). Returns id, name, profession, office, status, what they are doing and recent tasks.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      run: async () => JSON.stringify(visibleTo(me).map(teamMember), null, 1),
    },
    {
      name: 'send_task',
      description:
        'Pass a task to a colleague. If they are out of the office, they are started in a new session first. They start working on it right away, and it shows as a card in their column of the board. By default you get their final answer back as a new message when they finish. Write the task so it stands on its own, since they do not see this conversation. Afterwards, tell the user who you passed it to.',
      inputSchema: {
        type: 'object',
        properties: {
          agent_id: { type: 'string', description: 'The colleague id, from list_agents.' },
          task: { type: 'string', description: 'What the colleague should do, with all the context needed.' },
          reply: {
            type: 'boolean',
            description: 'Default true: when the colleague finishes, you get their final answer as a new message. Set false for fire-and-forget.',
          },
        },
        required: ['agent_id', 'task'],
        additionalProperties: false,
      },
      run: ({ agent_id, task, reply }) => sendTask(me, agent_id, task, reply !== false),
    },
    {
      name: 'set_current_task',
      description: `Set the label under your name in Mini Office: what you are doing right now, written by you, at most ${CURRENT_TASK_MAX} characters, in the user's language (e.g. "Fixing login bug", "Waiting for review"). Call it when you start a request and whenever your focus changes, so it stays up to date. An empty text clears it.`,
      inputSchema: {
        type: 'object',
        properties: {
          text: { type: 'string', description: `What you are doing now, at most ${CURRENT_TASK_MAX} characters.` },
        },
        required: ['text'],
        additionalProperties: false,
      },
      run: ({ text }) => setCurrentTask(me, text),
    },
    {
      name: 'set_work_summary',
      description: `Save a short summary of what you have been working on, shown to the user on your page in Mini Office when they open it. Write it yourself, in free text and in the user's language, at most ${WORK_SUMMARY_MAX} characters: what you worked on and where it stands (done, waiting for the user, blocked, next step). It replaces the previous summary, so cover the work as a whole, not only the last message. Call it when you finish a request, before your final answer.`,
      inputSchema: {
        type: 'object',
        properties: {
          summary: { type: 'string', description: `The summary, at most ${WORK_SUMMARY_MAX} characters.` },
        },
        required: ['summary'],
        additionalProperties: false,
      },
      run: ({ summary }) => setWorkSummary(me, summary),
    },
    // Tools from extensions (the Tasks extension adds the board tools).
    ...mcpExtTools.filter((tool) => toolVisible(tool, mcpCaller(me))).map((tool) => ({
      name: tool.name,
      description: typeof tool.description === 'function' ? tool.description(mcpCaller(me)) : tool.description,
      inputSchema: tool.inputSchema,
      // Checked again on each call: the agent may have changed since it listed the tools.
      run: (args) => {
        if (!toolVisible(tool, mcpCaller(me))) throw new Error(`The tool ${tool.name} is not available to you.`);
        return tool.run(mcpCaller(me), args || {});
      },
    })),
  ];
}

const mcpCaller = (agent) => ({ id: agent.id, name: agent.name, cwd: agent.cwd, profession: professionOf(agent) });

function toolVisible(tool, caller) {
  if (!extensionHost.availableIn(tool.ext, caller.cwd)) return false; // an extension of other projects
  if (typeof tool.visible !== 'function') return true;
  try {
    return tool.visible(caller) !== false;
  } catch (err) {
    console.warn(`[ext:${tool.ext}] ${tool.name} visible`, err);
    return false;
  }
}

// The label under the agent's name, written by the agent itself. Too long is refused, so it
// rewrites it shorter instead of the app cutting it in the middle.
function setCurrentTask(agent, raw) {
  const text = String(raw || '').replace(/\s+/g, ' ').trim();
  if (text.length > CURRENT_TASK_MAX) throw new Error(`"${text}" has ${text.length} characters; the limit is ${CURRENT_TASK_MAX}. Write it shorter.`);
  const task = setAgentTask(agent, text);
  send('agent:task', agent.id, task);
  return task ? `Set your current task to "${task.text}".` : 'Cleared your current task.';
}

// New conversation (button or a /clear typed by hand): the current task would be lost with the
// context, so it becomes a card in the agent's To do on the office's board (Tasks extension),
// with what is known about it, and the label is cleared. Runs once: the label is gone after.
function currentTaskToCard(agent) {
  const label = agent.task?.text;
  if (!label) return;
  setAgentTask(agent, '');
  send('agent:task', agent.id, null);
  const add = mcpExtTools.find((tool) => tool.name === 'add_task');
  const caller = mcpCaller(agent);
  if (!add || !toolVisible(add, caller)) return;
  try {
    // Already on the board (the agent made the card itself): no copy.
    const list = mcpExtTools.find((tool) => tool.name === 'list_tasks');
    const cards = list ? JSON.parse(list.run(caller, {})).cards || [] : [];
    if (cards.some((c) => c.assignee?.id === agent.id && c.status !== 'done' && c.title.trim().toLowerCase() === label.toLowerCase())) return;
  } catch (err) {
    console.warn('[clear] list_tasks', err.message);
  }
  const lines = [t('clearCard.intro', { name: agent.name })];
  if (agent.summary?.text) lines.push('', `**${t('clearCard.summary')}:** ${agent.summary.text}`);
  if (agent.tasks?.[0]?.text) lines.push('', `**${t('clearCard.lastRequest')}:** ${agent.tasks[0].text}`);
  try {
    add.run(caller, { title: label, details: lines.join('\n'), assignee: agent.id });
  } catch (err) {
    console.warn('[clear] add_task', err.message);
  }
}

// The agent's own summary of its work (set_work_summary). Too long is refused, so the agent
// rewrites it shorter instead of the app cutting it in the middle.
function setWorkSummary(agent, summary) {
  const text = String(summary || '').replace(/\s+/g, ' ').trim();
  if (!text) throw new Error('The summary is empty.');
  if (text.length > WORK_SUMMARY_MAX) throw new Error(`The summary has ${text.length} characters; the limit is ${WORK_SUMMARY_MAX}. Write it shorter.`);
  agent.summary = { text, at: new Date().toISOString() };
  saveAgents();
  send('agent:summary', agent.id, agent.summary);
  return 'Saved your work summary.';
}

// ---------- Old notes (only to convert them, see migrateNotes) ----------

const NOTES_MAX = 100000;
const cleanNotes = (text) => String(text || '').replace(/\r\n/g, '\n').slice(0, NOTES_MAX).trimEnd();

function newNote(author, text) {
  const now = new Date().toISOString();
  return { id: crypto.randomUUID().slice(0, 8), author: author.author, authorName: author.authorName, text, createdAt: now, updatedAt: now };
}

function handleMcpRequest(req, res, agentId) {
  const me = findAgent(agentId);
  // Só POST: sem canal de eventos do servidor para o cliente.
  if (!me || req.method !== 'POST') {
    res.writeHead(me ? 405 : 404).end();
    return;
  }
  let body = '';
  req.setEncoding('utf8');
  req.on('data', (chunk) => {
    body += chunk;
    if (body.length > 2_000_000) req.destroy();
  });
  req.on('end', async () => {
    let answer;
    try {
      answer = await mcp.handleMessage(JSON.parse(body), teamTools(me));
    } catch (err) {
      answer = { jsonrpc: '2.0', id: null, error: { code: -32700, message: err.message } };
    }
    if (!answer) return res.writeHead(202).end();
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(answer));
  });
}

function startHookServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const route = req.url.match(/^\/mcp\/([0-9a-f]+)\/([0-9a-f-]+)$/);
      if (route && route[1] === hookToken) return handleMcpRequest(req, res, route[2]);
      const isUsage = req.url === `/usage/${hookToken}`;
      const m = req.url.match(/^\/hook\/([0-9a-f]+)\/([0-9a-f-]+)$/);
      if (req.method !== 'POST' || (!isUsage && (!m || m[1] !== hookToken))) {
        res.writeHead(404).end();
        return;
      }
      let body = '';
      req.setEncoding('utf8');
      req.on('data', (chunk) => {
        body += chunk;
        if (body.length > 2_000_000) req.destroy();
      });
      req.on('end', () => {
        res.writeHead(204).end();
        try {
          if (isUsage) onUsage(JSON.parse(body));
          else onHook(m[2], JSON.parse(body));
        } catch (err) {
          console.warn('[hooks] evento inválido', err.message);
        }
      });
    });
    server.on('error', (err) => {
      console.warn('[hooks] servidor indisponível; atividade desligada', err.message);
      resolve();
    });
    server.listen(0, '127.0.0.1', () => {
      hookPort = server.address().port;
      resolve();
    });
  });
}

function killAll() {
  for (const id of [...running.keys()]) stopAgent(id);
}

// ---------- Janela ----------

const currentTheme = () => Themes.resolve(settings.theme, nativeTheme.shouldUseDarkColors);
const titleBarColors = () => ({ color: currentTheme().ui.sidebar, symbolColor: currentTheme().ui.text, height: 39 });
const themeState = () => ({ choice: settings.theme, id: currentTheme().id });

let shownTheme = null; // the theme on screen now

// Everything that isn't the page: the system's menus and dialogs, the window frame, and the tools
// in the terminals that follow the theme (they ask for the new colors and repaint).
function applyTheme() {
  nativeTheme.themeSource = settings.theme === Themes.SYSTEM ? 'system' : currentTheme().dark ? 'dark' : 'light';
  const state = themeState();
  const changed = shownTheme !== state.id;
  shownTheme = state.id;
  if (changed) {
    for (const { win } of localWindows()) {
      if (win.isDestroyed()) continue;
      win.setBackgroundColor(currentTheme().ui.bg);
      if (!platform.isMac) win.setTitleBarOverlay(titleBarColors());
    }
  }
  send('theme:changed', state);
  if (changed) for (const [id, proc] of running) if (screens.followsTheme(id)) proc.write(Themes.changeReport(currentTheme()));
}

// The computer went dark or light.
nativeTheme.on('updated', () => {
  if (settings?.theme === Themes.SYSTEM && shownTheme && currentTheme().id !== shownTheme) applyTheme();
});

ipcMain.on('theme:get', (e) => (e.returnValue = themeState()));
ipcMain.handle('theme:set', (_e, id) => {
  if (!Themes.has(id) || id === settings.theme) return;
  settings = { ...settings, theme: id };
  saveSettings();
  applyTheme();
});

// The app's own top bar (#topbar, 40px) takes the place of the system title bar.
// Mac: traffic lights inside the bar. Linux/Windows: no system frame, and the window
// buttons (minimize, maximize, close) are drawn over the right end of the bar in its colors,
// like VS Code. The menu stays reachable with Alt, and its shortcuts keep working.
function windowChrome() {
  if (platform.isMac) {
    return {
      titleBarStyle: 'hiddenInset',
      trafficLightPosition: { x: 14, y: 14 }, // centralizado na barra de cima (40px)
    };
  }
  return {
    titleBarStyle: 'hidden',
    // 39px: leaves the bar's 1px bottom border visible under the buttons.
    titleBarOverlay: titleBarColors(),
    autoHideMenuBar: true,
  };
}

// Each window is a whole interface of its own: it picks its office, its conversation and its
// screens. The agents run here, in the main process, so closing or reloading a window doesnt
// stop them: a window shows the terminal of a working agent from a snapshot (agents:attach).
// ui: the window's own interface state (OWN_KEYS). restored: it was open when the app closed.
function createWindow({ bounds = null, maximized = false, ui = {}, restored = false } = {}) {
  const place = placeOf(bounds, screen.getAllDisplays());
  const win = new BrowserWindow({
    width: 1300,
    height: 820,
    ...(place || {}),
    minWidth: 700,
    minHeight: 400,
    backgroundColor: currentTheme().ui.bg,
    ...windowChrome(),
    icon: APP_ICON,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  const { id } = win.webContents;
  const entry = { id, win, ui: { ...ui }, viewing: null, ready: false, restored };
  windows.set(id, entry);
  if (maximized) win.maximize();

  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  // Links nunca abrem dentro do app; vão para o navegador padrão.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  // Links dentro de uma página do painel: http(s) vai para o navegador; outra página
  // local continua no painel.
  win.webContents.on('will-frame-navigate', (e) => {
    if (e.isMainFrame || e.url.startsWith(`${pages.SCHEME}:`) || e.url === 'about:blank') return;
    e.preventDefault();
    if (/^https?:\/\//i.test(e.url)) shell.openExternal(e.url);
  });

  // Gone from the window (closed, or ⌘R building the interface again): its terminals too.
  const detach = () => detachWindow(entry);
  win.webContents.on('did-start-navigation', (e) => {
    if (e.isMainFrame && !e.isSameDocument) detach();
  });

  // Voltou para a janela: o agente aberto já foi visto.
  win.on('focus', () => {
    // The window used last goes to the end of the list (see mainWindow).
    windows.delete(id);
    windows.set(id, entry);
    saveWindows();
    if (entry.viewing) markSeen(entry.viewing);
    checkFolders();
  });

  for (const event of ['resize', 'move', 'maximize', 'unmaximize']) win.on(event, saveWindows);

  win.on('closed', () => {
    windows.delete(id);
    detach();
    // The last window stays saved, to come back on the next launch.
    if (localWindows().length) return saveWindows();
    // Hidden windows of extensions (the Remote extension's WebRTC) would keep the app open.
    for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.destroy();
  });
  saveWindows();
  return entry;
}

function detachWindow(entry) {
  entry.viewing = null;
  entry.ready = false;
  for (const set of attached.values()) set.delete(entry.id);
  stopMemoryWatch(entry.id);
  viewingChanged();
}

// The windows of the last launch, or the first one.
function openSavedWindows() {
  const saved = savedWindows(uiState.windows);
  if (!saved.length) saved.push({ ui: ownUi() });
  for (const w of saved) createWindow({ ...w, restored: true });
}

// The last values of the windows' own interface state (data/ui.json).
const ownUi = () => Object.fromEntries([...OWN_KEYS].filter((key) => key in uiState).map((key) => [key, uiState[key]]));

// Another window, a little below the one in use and like it. cwd: the office it opens on.
function openNewWindow(from = localWindow(), cwd = null) {
  const ui = { ...(from ? from.ui : ownUi()) };
  delete ui['ext-view'];
  delete ui['side-pane'];
  if (cwd) {
    ui['current-office'] = cwd;
    delete ui.lastActive;
  }
  const at = from?.win.getNormalBounds();
  const bounds = at && { ...at, x: at.x + 28, y: at.y + 28 };
  createWindow({ bounds, ui });
}

// In ui.json, in the order they were used (the last one opens in front). Not while quitting:
// the windows close one by one then, and all of them have to come back.
function saveWindows() {
  const local = localWindows();
  if (quitting || !uiFile || !local.length) return;
  uiState.windows = local.map(({ win, ui }) => ({ bounds: win.getNormalBounds(), maximized: win.isMaximized(), ui }));
  if (!uiTimer) uiTimer = setTimeout(writeUi, 1000);
}

// The window used last: it gets what only one window should do (start an agent, open a
// conversation, play a sound). One still loading cant hear yet, so a ready one goes first.
function mainWindow() {
  const list = [...windows.values()].reverse();
  return list.find((w) => w.ready) || list[0] || null;
}

// The ones on this computer; the others are in a browser (src/remote-window.js) and have no win.
const localWindows = () => [...windows.values()].filter((w) => w.win);

function localWindow() {
  const list = localWindows().reverse();
  return list.find((w) => w.ready) || list[0] || null;
}

const windowOf = (e) => BrowserWindow.fromWebContents(e.sender) || localWindow()?.win;

function sendTo(id, channel, ...args) {
  const w = windows.get(id);
  if (w?.remote) w.remote.event(channel, args);
  else if (w && !w.win.isDestroyed()) w.win.webContents.send(channel, ...args);
}

// Every window, and the phones.
function send(channel, ...args) {
  for (const id of windows.keys()) sendTo(id, channel, ...args);
  remoteNotify(channel, args);
}

function sendOthers(id, channel, ...args) {
  for (const other of windows.keys()) if (other !== id) sendTo(other, channel, ...args);
}

function sendMain(channel, ...args) {
  const w = mainWindow();
  if (w) sendTo(w.id, channel, ...args);
}

// Like ipcMain.handle, for what changes the app's data: the window that asked paints the change
// itself, and the others read the agents, the offices, you and the settings again.
function handleShared(channel, fn) {
  ipcMain.handle(channel, async (e, ...args) => {
    const result = await fn(e, ...args);
    sendOthers(e.sender.id, 'state:changed');
    return result;
  });
}

ipcMain.on('window:ready', (e) => {
  const w = windows.get(e.sender.id);
  if (!w) return;
  w.ready = true;
  viewingChanged();
});
ipcMain.on('window:new', (e, cwd) => openNewWindow(windows.get(e.sender.id), typeof cwd === 'string' ? cwd : null));

// The system's menu: Electron's usual one, with New window. On the Mac, also in the Dock.
function buildMenus() {
  const newWindow = { label: t('menu.newWindow'), click: () => openNewWindow() };
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      ...(platform.isMac ? [{ role: 'appMenu' }] : []),
      {
        label: t('menu.file'),
        submenu: [{ ...newWindow, accelerator: 'CmdOrCtrl+Shift+N' }, { type: 'separator' }, { role: platform.isMac ? 'close' : 'quit' }],
      },
      { role: 'editMenu' },
      { role: 'viewMenu' },
      { role: 'windowMenu' },
    ]),
  );
  app.dock?.setMenu(Menu.buildFromTemplate([newWindow]));
}

// ---------- IPC ----------

ipcMain.handle('settings:get', () => publicSettings());

// Settings → Permissions (macOS).
const permissions = createPermissions({ prefs: systemPreferences, openUrl: (url) => shell.openExternal(url) });
ipcMain.handle('permissions:list', () => permissions.list());
ipcMain.handle('permissions:open', (_e, id) => permissions.open(String(id)));

handleShared('settings:set', (_e, patch) => {
  const before = settings.language;
  settings = cleanSettings(patch || {}, settings);
  saveSettings();
  updateBadge();
  updateKeepAwake();
  if (settings.language !== before) changeLanguage();
  updates?.setEnabled(settings.updateCheck);
  if (patch?.theme) applyTheme();
  return publicSettings();
});

// ---------- Updates: is there a newer main on GitHub? ----------

let updates = null;

function startUpdateCheck() {
  updates = createUpdateChecker({
    appDir: app.getAppPath(),
    fetchFn: (url, opts) => net.fetch(url, opts),
    enabled: settings.updateCheck,
    onChange: (state) => send('updates:changed', state),
  });
  updates.start();
}

ipcMain.handle('updates:get', () => updates?.get() || null);
ipcMain.handle('updates:check', () => updates?.check() || null);

// Repo the app was built from (source.json, written by scripts/package.js). With `npm start`
// the app runs from the repo itself.
function updateSource() {
  try {
    const src = JSON.parse(fs.readFileSync(path.join(app.getAppPath(), 'source.json'), 'utf8'));
    if (typeof src.repo === 'string') return { repo: src.repo, production: src.production === true };
  } catch {}
  return app.isPackaged ? null : { repo: app.getAppPath(), production: false };
}

// "Update available": asks first, then opens a terminal running update.sh (pull, npm install,
// build.sh, which closes this app and reopens the new one).
ipcMain.handle('updates:install', async (e) => {
  const win = windowOf(e);
  const src = updateSource();
  const script = src && path.join(src.repo, 'update.sh');
  if (process.platform === 'win32' || !script || !fs.existsSync(script)) {
    await dialog.showMessageBox(win, { type: 'info', message: t('updates.manualTitle'), detail: t('updates.manualDetail') });
    return { error: 'manual' };
  }
  const working = [...running.keys()].length;
  const detail = [t('updates.confirmDetail'), working ? t('updates.confirmRunning', { count: working }) : ''].filter(Boolean).join('\n\n');
  const { response } = await dialog.showMessageBox(win, {
    type: 'question',
    message: t('updates.confirmTitle'),
    detail,
    buttons: [t('updates.confirmOk'), t('form.cancel')],
    defaultId: 0,
    cancelId: 1,
  });
  if (response !== 0) return { error: 'cancelled' };
  const want = updates?.get()?.remote?.commit || '';
  // --pid: update.sh closes this instance before the build (it can be the installed app, a
  // build in dist/ or npm start), so the new app doesnt just focus the old window.
  const command = `${shellQuote(script)}${src.production ? ' --production' : ''}${want ? ` --commit ${want}` : ''} --pid ${process.pid}`;
  const failed = async () => {
    await dialog.showMessageBox(win, { type: 'warning', message: t('updates.terminalFailed'), detail: t('updates.manualDetail') });
    return { error: 'failed' };
  };
  if (!platform.isMac) {
    const term = platform.linuxTerminal(command, { env: shellEnv(), quote: shellQuote });
    if (!term) return failed();
    return new Promise((resolve) => {
      const child = execFile(term.file, term.args, { env: shellEnv(), cwd: src.repo }, () => {});
      child.once('error', () => resolve(failed()));
      child.once('spawn', () => resolve({ ok: true }));
    });
  }
  // The command goes as an argument, never inside the AppleScript text.
  const apple = 'on run argv\ntell application "Terminal"\ndo script (item 1 of argv)\nactivate\nend tell\nend run';
  return new Promise((resolve) => execFile('osascript', ['-e', apple, command], (err) => resolve(err ? failed() : { ok: true })));
});

// Textos da interface no idioma escolhido (com o inglês por baixo).
ipcMain.handle('i18n:get', () => i18n.bundle());
ipcMain.handle('usage:get', () => usageState);
ipcMain.handle('usage:label', (_e, account, label) => setUsageState(usage.setLabel(usageState, account, label)));
ipcMain.handle('usage:color', (_e, account, color) => setUsageState(usage.setColor(usageState, account, color)));

// ---------- Git: repositório e branch para a barra de status ----------

function git(dir, args) {
  return new Promise((resolve) =>
    execFile('git', ['-C', dir, ...args], { timeout: 3000 }, (err, out) => resolve(err ? null : out.trim() || null)),
  );
}

// Raiz do repositório que contém dir, ou null fora de um.
const repoRoot = (dir) => git(dir, ['rev-parse', '--show-toplevel']);

// Branch de um repositório; com HEAD solto, o hash curto.
const branchOf = async (dir) =>
  (await git(dir, ['symbolic-ref', '--short', '-q', 'HEAD'])) || git(dir, ['rev-parse', '--short', 'HEAD']);

const workRepos = new Map(); // agentId -> raiz do repo onde ele mexeu por último (some ao reiniciar)
const repoAsks = new Map(); // agentId -> número da última consulta, para descartar respostas atrasadas

async function trackWorkRepo(agent, event) {
  if (event.hook_event_name !== 'PreToolUse') return;
  const target = workdir.pathFromTool(event.tool_name, event.tool_input, event.cwd || agent.cwd);
  const dir = target && workdir.existingDir(target);
  if (!dir) return;
  const ask = (repoAsks.get(agent.id) || 0) + 1;
  repoAsks.set(agent.id, ask);
  const root = await repoRoot(dir);
  if (repoAsks.get(agent.id) !== ask || !running.has(agent.id)) return;
  if (!root || workRepos.get(agent.id) === root) return;
  workRepos.set(agent.id, root);
  send('agent:repo', agent.id, root);
}

ipcMain.handle('git:repo', (_e, id) => workRepos.get(id) || null);

// Arquivos que cada agente editou, por repositório, para as mudanças mostrarem só o que é
// dele num escritório com vários repos: agent.touched = { [raiz]: { files: { rel: ms }, at } }.
async function trackTouched(agent, event) {
  if (event.hook_event_name !== 'PreToolUse') return;
  const files = workdir.filesFromTool(event.tool_name, event.tool_input, event.cwd || agent.cwd);
  let changed = false;
  for (const file of files) {
    const dir = workdir.existingDir(path.dirname(file));
    const root = dir && (await repoRoot(dir));
    if (!root) continue;
    // A raiz vem do git sem links simbólicos (/tmp -> /private/tmp); o arquivo também.
    const rel = path.relative(realPath(root), path.join(realPath(dir), path.relative(dir, file)));
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue;
    const entry = ((agent.touched ||= {})[root] ||= { files: {} });
    entry.files[rel.split(path.sep).join('/')] = entry.at = Date.now();
    changed = true;
  }
  if (changed) saveAgents();
}

function realPath(p) {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return p;
  }
}

// Repositório e branch de uma pasta. Fora de um repo, devolve só a pasta.
ipcMain.handle('git:info', async (_e, dir) => {
  if (typeof dir !== 'string' || !dir) return null;
  const root = await repoRoot(dir);
  return root ? { root, branch: await branchOf(root) } : { root: null, branch: null };
});

// Repositórios no primeiro nível de subpastas (a pasta de uma empresa, por exemplo).
ipcMain.handle('git:repos', async (_e, dir) => {
  if (typeof dir !== 'string' || !dir) return [];
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const subs = entries
    .filter((e) => e.isDirectory() && !e.name.startsWith('.') && fs.existsSync(path.join(dir, e.name, '.git')))
    .map((e) => path.join(dir, e.name))
    .sort((a, b) => a.localeCompare(b));
  return Promise.all(subs.slice(0, 50).map(async (root) => ({ root, branch: await branchOf(root) })));
});

ipcMain.handle('me:get', () => me);
handleShared('me:update', (_e, { name, appearance }) => {
  me = { name: String(name || '').trim().slice(0, 40), appearance };
  saveAgents();
  return me;
});

function changeLanguage() {
  i18n.setLanguage(settings.language);
  send('i18n:changed', i18n.bundle());
  buildMenus();
}

// Volta tudo para o config.json do projeto.
handleShared('settings:reset', () => {
  const before = settings.language;
  settings = baseSettings();
  if (settings.language !== before) changeLanguage();
  applyTheme();
  try {
    fs.rmSync(settingsFile, { force: true });
  } catch {}
  updateBadge();
  return publicSettings();
});

ipcMain.on('settings:reveal', () => {
  if (fs.existsSync(settingsFile)) shell.showItemInFolder(settingsFile);
  else shell.openPath(path.dirname(settingsFile));
});

ipcMain.handle('app:about', () => ({
  author: require('../package.json').author,
  version: app.getVersion(),
}));

ipcMain.handle('dialog:pickFolder', async (e, defaultPath, title) => {
  const result = await dialog.showOpenDialog(windowOf(e), {
    title: title || t('dialog.pickFolder'),
    defaultPath,
    properties: ['openDirectory', 'createDirectory'],
  });
  return result.canceled ? null : result.filePaths[0];
});

ipcMain.handle('agents:list', () => agents.map(publicAgent));

ipcMain.handle('offices:list', () => ({ offices, order: officeOrder }));

// Atualiza só os campos enviados (nome, descrição, recolhido).
handleShared('offices:update', (_e, cwd, patch) => {
  const office = { name: path.basename(cwd), description: '', ...offices[cwd] };
  if (patch.name !== undefined) office.name = patch.name.trim() || path.basename(cwd);
  if (patch.description !== undefined) office.description = patch.description.trim();
  const here = agents.filter((a) => a.cwd === cwd);
  const blocked = (a) => [mcpAccess.deniedFor(office.mcpAccess, a.id).join(), toolRules.rulesFor(office, a).join()].join('|');
  const before = new Map(here.map((a) => [a.id, blocked(a)]));
  if (patch.mcpAccess !== undefined) office.mcpAccess = mcpAccess.cleanAccess(patch.mcpAccess, here.map((a) => a.id));
  if (patch.toolRules !== undefined) {
    const rules = toolRules.cleanRules(patch.toolRules);
    if (rules.length) office.toolRules = rules;
    else delete office.toolRules;
  }
  // Regras importadas do .claude/settings.json da pasta: saem de lá (agora valem só pelo escritório).
  const { changed: projectChanged, error: projectError } = dropFromProject(cwd, patch.removeFromProject);
  // Quem está trabalhando só pega a mudança ao reiniciar.
  const affected = here
    .filter((a) => running.has(a.id) && providerOf(a) === 'claude' && (projectChanged || before.get(a.id) !== blocked(a)))
    .map((a) => a.id);
  if (patch.setupScript !== undefined) office.setupScript = String(patch.setupScript).trim().slice(0, 4000);
  if (patch.runScript !== undefined) office.runScript = String(patch.runScript).trim().slice(0, 1000);
  if (patch.hours !== undefined) {
    const hours = cleanHours(patch.hours, office.hours);
    if (hours) office.hours = hours;
    else delete office.hours;
  }
  if (patch.look !== undefined) {
    // Visual do escritório no mapa: índice da paleta de cada parte, ou automático.
    const look = {};
    for (const k of ['wall', 'floor', 'sofa']) {
      const v = patch.look?.[k];
      if (Number.isInteger(v) && v >= 0 && v < 32) look[k] = v;
    }
    if (Object.keys(look).length) office.look = look;
    else delete office.look;
  }
  if (patch.icon !== undefined) {
    // The icon in place of the initials, and the site it came from (null: back to the initials).
    const data = cleanIcon(patch.icon?.data);
    if (data) office.icon = { data, url: String(patch.icon.url || '').slice(0, 2000) };
    else delete office.icon;
  }
  offices[cwd] = office;
  saveAgents();
  return { office, affected, projectError };
});

// Arquivos .claude.json de todos os perfis (onde ficam os servidores MCP do usuário e locais).
function claudeJsonFiles() {
  const files = [];
  for (const entry of claudeConfigDirs()) {
    if (entry.endsWith('.json')) files.push(entry); // o ~/.claude.json também começa com ".claude"
    else files.push(path.join(entry, '.claude.json'));
  }
  return files;
}

// Tira do .claude/settings.json da pasta as regras que passaram para o app.
function dropFromProject(cwd, rules) {
  if (!Array.isArray(rules) || !rules.length) return { changed: false, error: null };
  const result = toolRules.removeFromProject(cwd, toolRules.cleanRules(rules));
  return { changed: result.removed > 0, error: result.error || null };
}

// Agentes rodando nesta pasta (fora o que já vai reiniciar) que só pegam uma mudança de
// bloqueios ao reiniciar.
const runningClaudeIn = (cwd, except) =>
  agents.filter((a) => a.cwd === cwd && a.id !== except && running.has(a.id) && providerOf(a) === 'claude').map((a) => a.id);

ipcMain.handle('rules:project', (_e, cwd) => (typeof cwd === 'string' && cwd ? toolRules.projectDeny(cwd) : []));

ipcMain.handle('mcp:servers', (_e, cwd) => (typeof cwd === 'string' && cwd ? mcpAccess.listServers(cwd, claudeJsonFiles()) : []));

// The favicon of a site, for the office form: the page cannot fetch other sites.
ipcMain.handle('offices:siteIcon', (_e, url) => fetchSiteIcon(url, { fetchFn: (address, opts) => net.fetch(address, opts) }));

// A pasta do escritório foi renomeada ou movida: passa os agentes, os dados do escritório
// e o histórico do Claude Code para o caminho novo.
handleShared('offices:relink', (_e, from, to) => {
  if (!folderMissing(from)) return { error: 'notMissing' };
  if (typeof to !== 'string' || !path.isAbsolute(to) || folderMissing(to)) return { error: 'notFound' };
  const moved = agents.filter((a) => a.cwd === from);
  // Uma sessão aberta continua escrevendo no histórico antigo enquanto ele muda de lugar.
  if (moved.some((a) => running.has(a.id))) return { error: 'running' };

  moveClaudeProject(from, to);
  for (const agent of moved) agent.cwd = to;

  // Se o destino já é um escritório, os agentes entram nele e ele continua como está.
  const office = offices[from];
  delete offices[from];
  if (office && !offices[to]) {
    offices[to] = office.name === path.basename(from) ? { ...office, name: path.basename(to) } : office;
  }
  officeOrder = officeOrder.includes(to)
    ? officeOrder.filter((c) => c !== from)
    : officeOrder.map((c) => (c === from ? to : c));
  saveAgents();
  extensionHost?.relinkProject(from, to);
  extensionHost?.emit('officeRelinked', from, to);
  checkFolders();
  return { agents: moved.map(publicAgent), offices, order: officeOrder };
});

handleShared('offices:reorder', (_e, cwds) => {
  officeOrder = cwds.filter((c) => typeof c === 'string');
  saveAgents();
});

// Reordena os agentes conforme a lista de ids; quem não estiver nela mantém a posição relativa no fim.
handleShared('agents:reorder', (_e, ids) => {
  const pos = new Map(ids.map((id, i) => [id, i]));
  agents = agents
    .map((a, i) => ({ a, i }))
    .sort((x, y) => (pos.get(x.a.id) ?? ids.length + x.i) - (pos.get(y.a.id) ?? ids.length + y.i))
    .map(({ a }) => a);
  saveAgents();
});

ipcMain.handle('agents:codexModels', () => providers.codexModels(codexHomes()));

handleShared('agents:create', (_e, def) => createAgent(def));

async function createAgent({ name, cwd, role, profession, instructions, appearance, provider, model, effort, isolated, command, toolRules: rules, removeFromProject }) {
  const chosen = pick(provider, PROVIDERS) || 'claude';
  const agent = {
    id: crypto.randomUUID(),
    sessionId: null, // criado quando o agente inicia
    name: name.trim() || path.basename(cwd),
    cwd,
    role: roles.cleanRole(role),
    profession: roles.cleanRole(role) ? '' : (profession || '').trim(),
    instructions: instructions || '',
    appearance: appearance || null,
    provider: chosen,
    model: providers.cleanModel(chosen, model),
    effort: pick(effort, EFFORTS),
    command: String(command || '').trim().slice(0, 1000),
    createdAt: new Date().toISOString(),
  };
  const ownRules = toolRules.cleanRules(rules);
  if (ownRules.length) agent.toolRules = ownRules;
  const project = dropFromProject(cwd, removeFromProject);
  const worktreeError = isolated ? await setIsolation(agent, true) : null;
  agents.push(agent);
  saveAgents();
  const affected = project.changed ? runningClaudeIn(cwd, agent.id) : [];
  return { ...publicAgent(agent), worktreeError, affected, projectError: project.error };
}

// Retorna a definição atualizada e se é preciso reiniciar a sessão
// para as mudanças valerem.
// O visual não exige reinício; nome, instruções, ferramenta, modelo e effort sim.
handleShared('agents:update', (_e, id, patch) => updateAgent(id, patch));

async function updateAgent(id, patch) {
  const agent = findAgent(id);
  if (!agent) return null;
  const name = patch.name !== undefined ? patch.name.trim() || agent.name : agent.name;
  const instructions = patch.instructions ?? agent.instructions;
  const role = patch.role !== undefined ? roles.cleanRole(patch.role) : roles.cleanRole(agent.role);
  const profession = role ? '' : patch.profession !== undefined ? patch.profession.trim() : agent.profession || '';
  const provider = pick(patch.provider, PROVIDERS) || providerOf(agent);
  const switching = provider !== providerOf(agent);
  const previous = switching ? agent.parked?.[provider] || {} : agent;
  const model = patch.model !== undefined ? providers.cleanModel(provider, patch.model) : previous.model || '';
  const effort = patch.effort !== undefined ? pick(patch.effort, EFFORTS) : previous.effort || '';
  // Entrar ou sair do worktree troca a pasta da sessão: a conversa recomeça.
  const isolating = typeof patch.isolated === 'boolean' && patch.isolated !== !!agent.isolated;
  const worktreeError = isolating ? await setIsolation(agent, patch.isolated) : null;
  const moved = isolating && !worktreeError;
  if (moved) agent.sessionId = null;
  const command = patch.command !== undefined ? String(patch.command).trim().slice(0, 1000) : agent.command || '';
  const ownRules = patch.toolRules !== undefined ? toolRules.cleanRules(patch.toolRules) : agent.toolRules || [];
  const project = dropFromProject(agent.cwd, patch.removeFromProject);
  const needsRestart =
    running.has(id) &&
    (switching ||
      moved ||
      (agent.command || '') !== command ||
      (agent.toolRules || []).join('\n') !== ownRules.join('\n') ||
      project.changed ||
      agent.name !== name ||
      agent.instructions !== instructions ||
      (agent.profession || '') !== profession ||
      roles.cleanRole(agent.role) !== role ||
      (agent.model || '') !== model ||
      (agent.effort || '') !== effort);
  providers.switchProvider(agent, provider);
  agent.name = name;
  agent.model = model;
  agent.effort = effort;
  agent.profession = profession;
  if (role) agent.role = role;
  else delete agent.role;
  agent.instructions = instructions;
  agent.command = command;
  if (ownRules.length) agent.toolRules = ownRules;
  else delete agent.toolRules;
  if (patch.appearance) agent.appearance = patch.appearance;
  saveAgents();
  const affected = project.changed ? runningClaudeIn(agent.cwd, id) : [];
  return { agent: publicAgent(agent), needsRestart, worktreeError, affected, projectError: project.error };
}

// ---------- Worktree por agente e mudanças ----------

const worktreesDir = () => (settings.worktreeDir ? expandHome(settings.worktreeDir) : path.join(dataDir, 'worktrees'));

// Pasta onde a sessão do agente roda: o worktree dele ou a pasta do escritório.
const workDir = (agent) => (agent.isolated && agent.worktree?.cwd) || agent.cwd;

// Liga ou desliga o worktree. Ao desligar, o worktree sai se não tiver nada sem commit
// (o branch fica). Devolve null ou o código do erro (o agente fica como estava).
async function setIsolation(agent, on) {
  if (!on) {
    if (agent.worktree) await worktrees.remove(agent.worktree);
    agent.isolated = false;
    return null;
  }
  const made = await worktrees.ensure({ baseDir: worktreesDir(), agent, existing: agent.worktree, prefix: settings.branchPrefix });
  if (made.error) {
    console.warn('[worktree] não criou', made.error, made.detail || '');
    return made.error;
  }
  agent.isolated = true;
  agent.worktree = withSetup(agent, made);
  return null;
}

// Worktree recém-criado num escritório com script de setup: ele roda antes do agente.
function withSetup(agent, made) {
  const { created, ...wt } = made;
  if (created && offices[agent.cwd]?.setupScript) wt.setupPending = true;
  return wt;
}

// Porta própria de cada agente, para apps de agentes diferentes não brigarem.
const agentPort = (agent) => 20000 + (parseInt(agent.id.replace(/-/g, '').slice(0, 6), 16) % 1000) * 10;

// Variáveis que o setup, o script de execução e o próprio agente recebem.
function agentVars(agent) {
  return {
    MINI_OFFICE_PORT: String(agentPort(agent)),
    MINI_OFFICE_ROOT: agent.isolated && agent.worktree?.root ? agent.worktree.root : agent.cwd,
    MINI_OFFICE_AGENT: agent.name,
  };
}

ipcMain.handle('agents:run', async (_e, id) => {
  const agent = findAgent(id);
  const script = agent && offices[agent.cwd]?.runScript;
  if (!script) return { error: 'noScript' };
  if (folderMissing(workDir(agent))) return { error: 'folderMissing' };
  const vars = { ...agentVars(agent), PORT: String(agentPort(agent)) };
  const exports = Object.entries(vars).map(([k, v]) => `${k}=${shellQuote(v)}`).join(' ');
  const command = `cd ${shellQuote(workDir(agent))} && export ${exports} && ${script}`;
  if (!platform.isMac) {
    // Linux: abre o terminal do sistema (o comando vai como argumento, nunca montado em texto de shell
    // além do shellQuote).
    const term = platform.linuxTerminal(command, { env: shellEnv(), quote: shellQuote });
    if (!term) return { error: 'failed' };
    return new Promise((resolve) => {
      const child = execFile(term.file, term.args, { env: shellEnv(), cwd: workDir(agent) }, () => {});
      child.once('error', () => resolve({ error: 'failed' }));
      child.once('spawn', () => resolve({ ok: true, port: vars.PORT }));
    });
  }
  // O comando vai como argumento, nunca dentro do texto do AppleScript.
  const apple = 'on run argv\ntell application "Terminal"\ndo script (item 1 of argv)\nactivate\nend tell\nend run';
  return new Promise((resolve) =>
    execFile('osascript', ['-e', apple, command], (err) => resolve(err ? { error: 'failed' } : { ok: true, port: vars.PORT })),
  );
});

// Antes de iniciar: o worktree pode ter sido apagado por fora. Recria do mesmo branch.
async function prepareWorktree(agent) {
  if (!agent.isolated || (agent.worktree && !folderMissing(agent.worktree.cwd))) return true;
  const made = await worktrees.ensure({ baseDir: worktreesDir(), agent, existing: agent.worktree, prefix: settings.branchPrefix });
  if (made.error) {
    console.warn('[worktree] não recriou', made.error, made.detail || '');
    return false;
  }
  agent.worktree = withSetup(agent, made);
  saveAgents();
  return true;
}

// PATH do shell de login: o app aberto pelo Finder não acha o gh nem as credenciais do git.
let toolPath = null;
async function toolEnv() {
  const env = shellEnv();
  if (!toolPath) toolPath = await usageProbe.loginPath(env);
  return { ...env, PATH: toolPath || env.PATH, GIT_TERMINAL_PROMPT: '0' };
}

const TOUCH_GRACE_MS = 60 * 1000; // arquivo recém-editado pode ainda não ter mudado no disco
const TOUCH_KEEP_MS = 12 * 60 * 60 * 1000; // repo sem nada pendente fica um tempo, para o push

// Mudanças só nos arquivos que o agente editou num repo (outro que não o da pasta dele).
// Arquivo que voltou a ficar igual sai da lista; o repo sai quando não sobra nada a fazer.
async function touchedChanges(agent, root) {
  const entry = agent.touched?.[root];
  if (!entry || folderMissing(root)) return { error: 'notRepo' };
  const result = await worktrees.changes({ dir: root, only: Object.keys(entry.files) });
  if (result.error) return result;
  const pending = new Set(result.files.flatMap((f) => [f.path, f.from].filter(Boolean)));
  const now = Date.now();
  for (const [file, at] of Object.entries(entry.files)) if (!pending.has(file) && now - at > TOUCH_GRACE_MS) delete entry.files[file];
  result.gone =
    !Object.keys(entry.files).length && !result.unpushed && (result.upstream || now - (entry.at || 0) > TOUCH_KEEP_MS);
  return result;
}

// Repositórios com mudanças do agente: o da pasta dele (tudo, como sempre) e os outros em
// que ele editou arquivos (só esses arquivos). root escolhe qual mostrar.
async function agentRepos(agent) {
  const dir = workDir(agent);
  const mainRoot = folderMissing(dir) ? null : await repoRoot(dir);
  const repos = mainRoot ? [{ root: mainRoot, main: true }] : [];
  for (const root of Object.keys(agent.touched || {})) {
    // O repo da pasta dele já aparece inteiro: não precisa guardar os arquivos.
    if (root === mainRoot) delete agent.touched[root];
    else repos.push({ root, main: false });
  }
  return repos;
}

function repoLabel(agent, root) {
  const rel = path.relative(agent.cwd, root);
  if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return rel;
  return root.startsWith(os.homedir() + path.sep) ? '~' + root.slice(os.homedir().length) : root;
}

async function agentChanges(id, wanted) {
  const agent = findAgent(id);
  if (!agent) return null;
  const base = agent.isolated ? agent.worktree?.base : null;
  const repos = await agentRepos(agent);
  const results = await Promise.all(
    repos.map((r) => (r.main ? worktrees.changes({ dir: workDir(agent), base }) : touchedChanges(agent, r.root))),
  );
  const list = [];
  let touchedChanged = false;
  repos.forEach((r, i) => {
    const res = results[i];
    if (!r.main && (res.error || res.gone)) {
      delete agent.touched[r.root];
      touchedChanged = true;
      return;
    }
    const label = r.main ? path.basename((agent.isolated && agent.worktree?.root) || r.root) : repoLabel(agent, r.root);
    list.push({ ...r, result: res, label, count: res.files?.length || 0 });
  });
  if (touchedChanged || repos.some((r) => !r.main)) saveAgents();
  if (!list.length) return { error: 'noRepoChanges', repos: [], name: agent.name };
  const pick =
    list.find((r) => r.root === wanted) || list.find((r) => r.main && (r.count || list.length === 1)) || list.find((r) => r.count) || list[0];
  const { gone, ...result } = pick.result;
  return {
    ...result,
    isolated: pick.main && !!agent.isolated,
    own: !pick.main,
    name: agent.name,
    selected: pick.root,
    repos: list.map(({ root, label, count, main }) => ({ root, label, count, main })),
  };
}

async function changesAction(id, action, arg, root) {
  const agent = findAgent(id);
  if (!agent) return { error: 'notFound' };
  const main = (await agentRepos(agent)).find((r) => r.main);
  if (root && root !== main?.root) {
    // Outro repo do escritório: só os arquivos do agente entram no commit.
    if (!agent.touched?.[root]) return { error: 'notFound' };
    switch (action) {
      case 'commit': {
        const c = await touchedChanges(agent, root);
        if (c.error) return c;
        saveAgents();
        return worktrees.commitAll(root, arg, [...new Set(c.files.flatMap((f) => [f.path, f.from].filter(Boolean)))]);
      }
      case 'push':
        return worktrees.push(root, await toolEnv());
      case 'pr':
        return worktrees.createPr(root, { base: null, env: await toolEnv(), draft: settings.prDraft });
    }
    return { error: 'notWorktree' };
  }
  const dir = workDir(agent);
  switch (action) {
    case 'commit':
      return worktrees.commitAll(dir, arg);
    case 'push':
      return worktrees.push(dir, await toolEnv());
    case 'pr':
      return worktrees.createPr(dir, { base: agent.isolated ? agent.worktree?.base : null, env: await toolEnv(), draft: settings.prDraft });
    case 'merge':
      return agent.isolated ? worktrees.mergeIntoBase(agent.worktree) : { error: 'notWorktree' };
  }
  return { error: 'failed' };
}

ipcMain.handle('changes:get', (_e, id, root) => agentChanges(id, root));

// ---------- Checkpoints: foto da pasta de trabalho a cada pedido ----------

const checkpointing = new Map(); // agentId -> promessa da foto em andamento (uma por vez)

function takeCheckpoint(agent, prompt) {
  if (!settings.checkpoints) return;
  const text = String(prompt || '').trim();
  if (!text || text.startsWith('/')) return;
  const label = (text.split('\n').find((l) => l.trim()) || text).slice(0, 120);
  const dir = workDir(agent);
  const previous = checkpointing.get(agent.id) || Promise.resolve();
  const next = previous
    .then(() => checkpoints.create(dir, agent.id, label, settings.checkpointsKeep))
    .catch((err) => console.warn('[checkpoint] falhou', err.message))
    .finally(() => checkpointing.get(agent.id) === next && checkpointing.delete(agent.id));
  checkpointing.set(agent.id, next);
}

ipcMain.handle('checkpoints:list', async (_e, id) => {
  const agent = findAgent(id);
  return agent ? checkpoints.list(workDir(agent), id) : [];
});

ipcMain.handle('checkpoints:restore', async (_e, id, checkpointId) => {
  const agent = findAgent(id);
  if (!agent) return { error: 'notFound' };
  await checkpointing.get(id);
  return checkpoints.restore(workDir(agent), id, checkpointId, t('checkpoints.beforeRestore'), settings.checkpointsKeep);
});
ipcMain.handle('changes:run', (_e, id, action, arg, root) => changesAction(id, action, arg, root));

// ---------- Memória do Claude Code (só leitura) ----------

// Perfis do Claude que são pastas (o ~/.claude.json também começa com ".claude").
function claudeProfileDirs() {
  return [...claudeConfigDirs()].filter((dir) => {
    try {
      return fs.statSync(dir).isDirectory();
    } catch {
      return false;
    }
  });
}

const memoryWatches = new Map(); // window id -> { watchers, timer }

function stopMemoryWatch(windowId) {
  const watch = memoryWatches.get(windowId);
  if (!watch) return;
  clearTimeout(watch.timer);
  for (const w of watch.watchers) w.close();
  memoryWatches.delete(windowId);
}

// Vigia a pasta de memória de cada perfil; se ela ainda não existe, a do projeto,
// para perceber quando for criada. Avisa a tela uma vez por rajada de mudanças.
function watchMemory(windowId, cwd) {
  stopMemoryWatch(windowId);
  if (!cwd) return;
  const watch = { watchers: [], timer: null };
  memoryWatches.set(windowId, watch);
  const changed = () => {
    clearTimeout(watch.timer);
    watch.timer = setTimeout(() => sendTo(windowId, 'memory:changed', cwd), 300);
  };
  for (const configDir of claudeProfileDirs()) {
    const dir = memory.memoryDir(configDir, cwd);
    for (const target of [dir, path.dirname(dir)]) {
      try {
        const w = fs.watch(target, changed);
        w.on('error', () => w.close());
        watch.watchers.push(w);
        break;
      } catch {
        // não existe: tenta a pasta de cima
      }
    }
  }
}

ipcMain.handle('memory:list', (_e, cwd) => {
  const result = memory.listMemory(String(cwd), claudeProfileDirs());
  const home = os.homedir();
  const short = (p) => (p.startsWith(home + path.sep) ? `~${p.slice(home.length)}` : p);
  for (const prof of result.profiles) prof.shortDir = short(prof.dir);
  result.dirs = result.dirs.map(short);
  return result;
});

ipcMain.handle('memory:watch', (e, cwd) => watchMemory(e.sender.id, cwd ? String(cwd) : null));

const deliveringTo = new Set(); // agents getting a request from an extension right now (a card)

// ---------- Is the agent free for a request from the app? ----------
// Cards (Tasks extension) and replies only go in when the agent is not busy with you.

// O Stop não chega quando você interrompe o agente (Esc). Sem nenhum hook por este tempo,
// o pedido é dado como encerrado para a tarefa não ficar presa para sempre.
const TURN_STALE_MS = 10 * 60 * 1000;
const DRAFT_HOLD_MS = 5 * 60 * 1000;

// Enter e Ctrl+C encerram o que você estava digitando. Setas e outras sequências não são texto,
// mas a colagem e o Shift+Enter (\x1b\r, uma linha nova no rascunho) são.
function noteTyping(id, data) {
  // Focus and mouse reports are not you doing something with the agent.
  if (!isTerminalReply(data) && !/^\x1b\[[IO<]/.test(data)) idle.touch(id);
  const escaped = data[0] === '\x1b';
  if (!escaped && /[\r\x03]$/.test(data)) draftUntil.delete(id);
  else if (!escaped || data === '\x1b\r' || data.startsWith('\x1b[200~')) draftUntil.set(id, Date.now() + DRAFT_HOLD_MS);
}

// A entrega manda colagem + Enter: no meio de um rascunho seu, enviaria os dois juntos.
function freeForRecurring(id) {
  if (deliveringTo.has(id) || waitingForUser.has(id)) return false;
  if (Date.now() - (openTurns.get(id) ?? 0) < TURN_STALE_MS) return false;
  return (draftUntil.get(id) ?? 0) <= Date.now();
}

// ---------- Expediente ----------
// Cada escritório pode ter horário: no começo, quem está fora entra; no fim, quem está livre
// sai e quem está no meio de um pedido sai quando terminar. Uma vez por dia em cada ponta,
// então você pode iniciar alguém fora do horário sem o app tirar ele de novo.
const leaving = new Set(); // agentes que saem assim que ficarem livres
const HOURS_TICK_MS = 30000;
const HOUR_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const toMinutes = (hhmm) => {
  const m = HOUR_RE.exec(hhmm || '');
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};
const localDay = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

function cleanHours(raw, prev) {
  if (!raw || typeof raw !== 'object') return null;
  const start = toMinutes(raw.start);
  const end = toMinutes(raw.end);
  const days = [...new Set((Array.isArray(raw.days) ? raw.days : []).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort();
  if (start === null || end === null || end <= start || !days.length) return null;
  const hours = { on: !!raw.on, start: raw.start, end: raw.end, days };
  // Mudou o horário: vale de novo hoje.
  if (prev && prev.start === hours.start && prev.end === hours.end && prev.days.join() === days.join() && prev.on === hours.on) {
    if (prev.openedOn) hours.openedOn = prev.openedOn;
    if (prev.closedOn) hours.closedOn = prev.closedOn;
  }
  return hours;
}

function checkHours() {
  const now = new Date();
  const today = localDay(now);
  const mins = now.getHours() * 60 + now.getMinutes();
  let changed = false;
  for (const [cwd, office] of Object.entries(offices)) {
    const h = office.hours;
    if (!h?.on || !h.days.includes(now.getDay())) continue;
    const start = toMinutes(h.start);
    const end = toMinutes(h.end);
    const here = agents.filter((a) => a.cwd === cwd);
    if (mins >= start && mins < end && h.openedOn !== today) {
      h.openedOn = today;
      changed = true;
      if (folderMissing(cwd)) continue;
      for (const a of here) {
        leaving.delete(a.id);
        if (!running.has(a.id)) sendMain('agent:autostart', a.id);
      }
    } else if (mins >= end && h.closedOn !== today) {
      h.closedOn = today;
      changed = true;
      for (const a of here) if (running.has(a.id)) leaving.add(a.id);
    }
  }
  if (changed) saveAgents();
  for (const id of [...leaving]) {
    if (!running.has(id)) {
      leaving.delete(id);
      continue;
    }
    if (openTurns.has(id) || !freeForRecurring(id) || background.list(id).length) continue;
    leaving.delete(id);
    stopAgent(id);
    send('agent:shiftEnded', id);
  }
}

// ---------- Idle for too long ----------
// Whoever has nothing going on for the hours in Settings leaves, like at the end of the work hours;
// the conversation continues from where it was. A request being worked on, a background task or a
// colleague's answer on the way count as something going on. Who waits for an approval or an answer
// of yours stays: leaving would lose the question.
function occupied(id) {
  if (deliveringTo.has(id) || background.list(id).length) return true;
  if (openTurns.has(id) && WORKING_ON_SCREEN.test(screens.text(id))) return true; // a long command gives no sign
  return replies.some((r) => r.to === id) || agents.some((a) => runs.list(a.id).some((run) => run.replyTo === id));
}

function checkIdle() {
  for (const id of [...running.keys()]) {
    if (occupied(id)) {
      idle.touch(id);
      continue;
    }
    if (!settings.idleLeave || waitingForUser.has(id) || !idle.over(id, settings.idleLeaveHours)) continue;
    stopAgent(id);
    send('agent:shiftEnded', id, 'idle');
  }
}

// ---------- Keep the computer awake ----------
// Extensions ask for it (the Tasks extension, while a recurring or triggered card waits for an
// agent); the app does it only with "Keep the computer awake" on in Settings.
const awakeRequests = new Set(); // extension ids
let awakeBlocker = null;
function updateKeepAwake() {
  const active = settings.keepAwake === 'always' || (settings.keepAwake === 'tasks' && awakeRequests.size > 0);
  if (active && awakeBlocker === null) awakeBlocker = powerSaveBlocker.start('prevent-app-suspension');
  if (!active && awakeBlocker !== null) {
    powerSaveBlocker.stop(awakeBlocker);
    awakeBlocker = null;
  }
}

function setAgentTask(agent, text) {
  text = String(text || '').trim().slice(0, CURRENT_TASK_MAX);
  agent.task = text ? { text } : null;
  saveAgents();
  return agent.task;
}

handleShared('agents:delete', async (_e, id) => {
  stopAgent(id);
  const leaving = findAgent(id);
  if (leaving?.worktree) await worktrees.remove(leaving.worktree); // com trabalho sem commit, fica
  if (leaving && offices[leaving.cwd]?.mcpAccess) offices[leaving.cwd].mcpAccess = mcpAccess.withoutAgent(offices[leaving.cwd].mcpAccess, id);
  clearAttention(id);
  const removedCwd = findAgent(id)?.cwd;
  agents = agents.filter((a) => a.id !== id);
  extensionHost?.emit('agentRemoved', { id, cwd: removedCwd }); // e.g. their cards go back to To do
  screens.close(id);
  saveAgents();
  remoteAgentsChanged();
});

// Últimas tarefas: as registradas pelos hooks; para agentes antigos, as do histórico da sessão.
ipcMain.handle('agents:tasks', (_e, id) => {
  const agent = findAgent(id);
  if (!agent) return [];
  // Filtra avisos do sistema gravados antes de serem ignorados no hook.
  const tasks = (agent.tasks || []).filter((t) => !String(t.text).startsWith('<'));
  if (tasks.length) return tasks.slice(0, 6);
  return recentTasks(findSessionFile(agent.sessionId, providerOf(agent)));
});

// resume = true: "Continuar a última sessão"; senão começa uma conversa nova.
// Busca no histórico das conversas de todos os agentes e nos cards dos quadros.
ipcMain.handle('search:history', (_e, rawQuery) => {
  const query = String(rawQuery || '').trim().slice(0, 200);
  if (query.length < 3) return [];
  const sources = agents.flatMap((a) => agentSessionFiles(a).map((file) => ({ file, agentId: a.id })));
  // Extensions search their own things too (the Tasks extension: the cards).
  const fromExtensions = searchProviders.flatMap((p) => {
    try {
      return (p.fn(query, 10) || []).filter((hit) => !hit.cwd || extensionHost.availableIn(p.ext, hit.cwd)).map((hit) => ({ ...hit, ext: p.ext }));
    } catch (err) {
      console.warn(`[ext:${p.ext}] search`, err.message);
      return [];
    }
  });
  return [...fromExtensions, ...search.searchSessions(sources, query, 40)];
});

ipcMain.handle('agents:usage', (_e, id) => {
  const agent = findAgent(id);
  return agent ? agentUsage(agent) : null;
});

ipcMain.handle('agents:start', async (e, id, cols, rows, resume) => {
  const agent = findAgent(id);
  if (!agent || !(await prepareWorktree(agent))) return false;
  // Another window started it first: this one shows the terminal that is already there.
  if (running.has(id)) return 'running';
  return startAgent(agent, cols, rows, { resume: !!resume, owner: e.sender.id });
});

// The terminal of a working agent, for a window that opens it now (see screens.snapshot).
ipcMain.handle('agents:attach', (e, id) => {
  if (!running.has(id)) return null;
  if (!attached.has(id)) attached.set(id, new Set());
  attached.get(id).add(e.sender.id);
  return screens.snapshot(id);
});

// The conversations this window reopens at launch (see createRestore in windows.js).
ipcMain.handle('sessions:claim', (e, active, office) => {
  if (!windows.get(e.sender.id)?.restored) return [];
  return restore.claim({ mode: settings.restoreSessions, active, office, officeOf: (id) => findAgent(id)?.cwd });
});

ipcMain.handle('folders:missing', () => checkFolders());

// Última sessão do agente, para a tela de fora do expediente oferecer "Continuar".
ipcMain.handle('agents:lastSession', (_e, id) => {
  const agent = findAgent(id);
  const file = agent && sessionFileOf(agent);
  if (!file) return null;
  let at = agent.sessionAt || null;
  try {
    at = fs.statSync(file).mtime.toISOString(); // última vez que a conversa mudou
  } catch {}
  return { sessionId: agent.sessionId, at };
});

// Finalizar expediente: encerra a sessão do Claude, o agente continua na lista.
ipcMain.handle('agents:stop', (e, id) => {
  if (!running.has(id)) return;
  stopAgent(id);
  sendOthers(e.sender.id, 'agent:shiftEnded', id);
});

ipcMain.handle('agents:restart', async (e, id, cols, rows) => {
  const agent = findAgent(id);
  if (!agent || folderMissing(agent.cwd)) return false; // não derruba a sessão sem poder voltar
  if (!(await prepareWorktree(agent))) return false;
  stopAgent(id);
  // Reinício por mudança no agente: a conversa continua.
  const started = startAgent(agent, cols, rows, { resume: true, owner: e.sender.id });
  if (!started) sendOthers(e.sender.id, 'agent:shiftEnded', id);
  return started;
});

// "Nova conversa": digita o comando que limpa o contexto (o mesmo que o usuário digitaria).
// O programa continua aberto; a troca de sessão chega pelos hooks, como num /clear digitado.
const CLEAR_COMMANDS = { claude: '/clear', codex: '/new' };
ipcMain.handle('agents:clear', async (e, id, interrupt) => {
  const agent = findAgent(id);
  const command = agent && CLEAR_COMMANDS[providerOf(agent)];
  if (!command) return { error: 'unsupported' };
  const proc = running.get(id);
  if (!proc) return { error: 'notRunning' };
  if (waitingForUser.has(id)) return { error: 'waiting' }; // um Enter responderia à pergunta aberta
  // Trabalhando, o comando entraria na fila: Esc para a tarefa antes (o usuário confirmou).
  if (interrupt) {
    proc.write('\x1b');
    await sleep(400);
    if (running.get(id) !== proc) return { error: 'notRunning' };
  }
  // Ctrl+U apaga o que estiver no campo, para o comando não grudar num rascunho.
  proc.write('\x15');
  await sleep(60);
  proc.write(command);
  await sleep(150); // a lista de comandos abre antes do Enter
  if (running.get(id) !== proc) return { error: 'notRunning' };
  proc.write('\r');
  currentTaskToCard(agent);
  return { ok: true };
});

ipcMain.on('agents:viewing', (e, id) => {
  const w = windows.get(e.sender.id);
  if (!w || w.viewing === (id || null)) return;
  w.viewing = id || null;
  if (w.viewing && windowInUse(w)) markSeen(w.viewing);
  viewingChanged();
});

// A conversation on screen in two windows has one terminal size, the one of the window you are
// using: each window hears which agents the others show.
function viewingChanged() {
  for (const w of windows.values()) {
    sendTo(w.id, 'windows:viewing', [...windows.values()].filter((x) => x !== w && x.viewing && !x.away).map((x) => x.viewing));
  }
}

ipcMain.on('pty:write', (e, id, data) => {
  if (isTerminalReply(data)) {
    const [first] = attached.get(id) || [];
    if (first !== undefined && first !== e.sender.id) return;
  }
  noteTyping(id, data);
  running.get(id)?.write(data);
  if (/\r$/.test(data) && data[0] !== '\x1b') customTurnStarted(id, '');
});

ipcMain.on('pty:resize', (e, id, cols, rows) => {
  if (!(cols > 0 && rows > 0) || !running.has(id)) return;
  running.get(id).resize(cols, rows);
  screens.resize(id, cols, rows);
  sendOthers(e.sender.id, 'pty:size', id, cols, rows);
});

ipcMain.on('open:external', (_e, url) => {
  if (/^https?:\/\//.test(url)) shell.openExternal(url);
});

// ---------- Windows in a browser ----------
// The Remote extension's desktop mode: it carries the connection (ctx.remote.desktop), and each
// browser is one more window here. See src/remote-window.js.

const remoteUi = new Map(); // browser -> its windows' own interface state, for the next one it opens
let remoteWindowsHost = null;

function remoteWindows() {
  return (remoteWindowsHost ||= createRemoteWindows({
    handlers: ipcHandlers,
    listeners: ipcListeners,
    open(entry) {
      entry.attachedTo = () => [...attached].filter(([, set]) => set.has(entry.id)).map(([id]) => id);
      windows.set(entry.id, entry);
    },
    reset: detachWindow,
    // Without a connection it cant be the one that starts an agent or plays the sound.
    away(entry, gone) {
      if (gone) entry.wasReady = entry.ready;
      entry.away = gone;
      entry.ready = gone ? false : entry.wasReady;
      if (gone) entry.focused = false;
      viewingChanged();
    },
    close(entry) {
      windows.delete(entry.id);
      detachWindow(entry);
    },
    isAttached: (agentId, windowId) => !!attached.get(agentId)?.has(windowId),
    boot(entry) {
      const { windows: _saved, ...state } = uiState;
      for (const key of OWN_KEYS) delete state[key];
      return { ui: { ...state, ...entry.ui, importedLocalStorage: true }, theme: themeState(), platform: process.platform, home: os.homedir() };
    },
    // The extension that carries the connection decides who gets in: that is done on this computer.
    refuses: (entry, channel, args) => (channel === 'ext:invoke' || channel === 'ext:call') && args[0] === entry.carrier && !entry.allow.includes(args[1]),
    readFile: createFiles({ root: app.getAppPath(), extFile: (id, rel) => extensionHost?.fileFor(id, rel) || null }),
    own: {
      // The page is in front and someone is using it.
      'remote:focus': (entry, on) => {
        entry.focused = !!on;
        if (!on) return;
        windows.delete(entry.id); // the window used last goes to the end (see mainWindow)
        windows.set(entry.id, entry);
        if (entry.viewing) markSeen(entry.viewing);
        checkFolders();
      },
      'remote:folder': (_entry, dir) => listFolder(dir ? expandHome(String(dir)) : '', os.homedir()),
      'remote:newFolder': (_entry, dir, name) => makeFolder(dir, name),
      'remote:upload': (_entry, agentId, chunk) => (findAgent(agentId) ? uploads().chunk(agentId, chunk || {}) : { error: 'left' }),
      'remote:installExtension': (_entry, dir) => extensionHost.install(String(dir)),
      'remote:page': (_entry, url) => pages.inline(String(url)),
      'remote:pageFile': (_entry, url, rel) => pages.fileNextTo(String(url), String(rel)),
    },
  }));
}

// For ctx.remote.desktop: link is { send(text, bulk) }; browser: an id of the one connecting.
function openRemoteWindow(carrier, link, { browser = '', allow = [] } = {}) {
  const ui = remoteUi.get(browser) || { ...(localWindow()?.ui || ownUi()) };
  const w = remoteWindows().create(link, { ui, allow });
  w.entry.carrier = carrier;
  remoteUi.set(browser, w.entry.ui);
  return w;
}

// ---------- Phone access ----------
// The connection to the phones (WebRTC, pairing by QR code, notifications and the phone page's
// UI) is the Remote extension's. The app keeps the API the phone uses (src/remote-api.js and
// remoteApi below): the agents, their terminal screens, answering menus and questions by walking
// with the arrows to the option (a plain Enter would pick the marked one, which is not always
// "Yes": in "trust this folder?" it is "No, exit"), and the extensions' phone screens. The
// extension passes the requests in with ctx.remote.request and gives the app a link to the
// phones with ctx.remote.serve, which the events below go through.

let remoteLink = null; // { ext, clients(), broadcast(event, data) } from ctx.remote.serve

function serveRemote(ext, link) {
  if (!link || typeof link.clients !== 'function' || typeof link.broadcast !== 'function') throw new Error('serve needs clients() and broadcast()');
  const mine = { ext: ext.id, clients: link.clients, broadcast: link.broadcast };
  remoteLink = mine;
  const stop = () => {
    if (remoteLink === mine) remoteLink = null;
  };
  ext.disposers.push(stop);
  return stop;
}

function remoteClients() {
  try {
    return remoteLink ? Number(remoteLink.clients()) || 0 : 0;
  } catch {
    return 0;
  }
}

function remoteBroadcast(event, data) {
  if (!remoteClients()) return;
  try {
    remoteLink.broadcast(event, data ?? null);
  } catch (err) {
    console.warn(`[ext:${remoteLink?.ext}] remote broadcast`, err.message);
  }
}

const KEYS = {
  enter: '\r',
  esc: '\x1b',
  up: '\x1b[A',
  down: '\x1b[B',
  left: '\x1b[D',
  right: '\x1b[C',
  tab: '\t',
  shiftTab: '\x1b[Z',
  ctrlC: '\x03',
  backspace: '\x7f',
};
const MENU_STEP_MS = 120; // tempo para a tela mostrar o cursor na opção nova

// Avisa o celular do que mudou; ele busca o resto. A tela de um agente muda muito:
// no máximo um aviso a cada 250 ms por agente.
let remoteAgentsTimer = null;
function remoteAgentsChanged() {
  if (remoteAgentsTimer) return;
  remoteAgentsTimer = setTimeout(() => {
    remoteAgentsTimer = null;
    remoteBroadcast('agents');
  }, 150);
}

const screenTimers = new Map();
function remoteScreenChanged(id) {
  if (screenTimers.has(id)) return;
  screenTimers.set(
    id,
    setTimeout(() => {
      screenTimers.delete(id);
      remoteBroadcast('screen', { id });
    }, 250),
  );
}

function remoteNotify(channel, args) {
  if (!remoteClients()) return;
  switch (channel) {
    case 'pty:data':
      return remoteScreenChanged(args[0]);
    case 'agent:activity':
    case 'agent:attention':
    case 'agent:task':
    case 'agent:summary':
    case 'agent:background':
    case 'pty:exit':
      return remoteAgentsChanged();
  }
}

function remoteAgent(a) {
  const on = running.has(a.id);
  return {
    id: a.id,
    name: a.name,
    role: roles.cleanRole(a.role),
    profession: professionOf(a),
    cwd: a.cwd,
    office: officeName(a.cwd),
    provider: providerOf(a),
    model: a.model || '',
    effort: a.effort || '',
    appearance: a.appearance || null,
    running: on,
    activity: on ? activity.get(a.id) || null : null,
    attention: attention.get(a.id) || null,
    waiting: on && waitingForUser.has(a.id),
    // Menu aberto na tela: o hook de aviso chega uns segundos depois dele.
    menu: on && !!screens.menu(a.id),
    task: a.task || null,
    background: on ? background.list(a.id).length : 0,
  };
}

// O celular pede a tela do agente várias vezes por segundo: só relê a conversa quando o
// arquivo da sessão muda.
const chatCache = new Map(); // agentId -> { key, messages }
function agentChat(agent) {
  const file = sessionFileOf(agent);
  if (!file) return [];
  let key;
  try {
    const st = fs.statSync(file);
    key = `${file}|${st.size}|${st.mtimeMs}`;
  } catch {
    return [];
  }
  const hit = chatCache.get(agent.id);
  if (hit?.key === key) return hit.messages;
  const messages = recentChat(file);
  chatCache.set(agent.id, { key, messages });
  return messages;
}

// Páginas HTML que o agente gera para o painel de artefatos, uma pasta por agente,
// ao lado da pasta de arquivos mandados pelo celular (fora do projeto e fora do temp).
function ensureArtifactsDir(agent) {
  const dir = path.join(dataDir, 'artifacts', agent.id);
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch {}
  return dir;
}

// Arquivos mandados pelo celular, uma pasta por agente (fora do projeto).
let uploadsHub = null;
const uploads = () => (uploadsHub ||= createUploads(path.join(dataDir, 'uploads')));
// The pixel avatar script, for the phone page (the Remote extension sends it with the page's UI).
let avatarCache = null;
function avatarScript() {
  const file = path.join(__dirname, 'renderer', 'vendor', 'habblaud-avatar.js');
  try {
    const mtime = fs.statSync(file).mtimeMs;
    if (avatarCache?.mtime !== mtime) avatarCache = { mtime, text: fs.readFileSync(file, 'utf8') };
    return avatarCache.text;
  } catch {
    return '';
  }
}

// Escritórios onde o celular pode contratar: os que existem no app e ainda têm a pasta.
function phoneOffices() {
  const all = [...officeOrder, ...agents.map((a) => a.cwd), ...Object.keys(offices)];
  return [...new Set(all)].filter((cwd) => typeof cwd === 'string' && cwd && !folderMissing(cwd));
}

// Campos do formulário do celular, já limpos (o resto da validação é do createAgent/updateAgent).
function phoneAgentFields(body) {
  const text = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
  const look = body.appearance;
  const appearance = look && typeof look === 'object' && !Array.isArray(look) && JSON.stringify(look).length < 4000 ? look : null;
  return {
    name: text(body.name, 80).trim(),
    profession: text(body.profession, 120),
    ...(body.role !== undefined ? { role: text(body.role, 20) } : {}),
    instructions: text(body.instructions, 20000),
    provider: text(body.provider, 20),
    model: text(body.model, 80),
    effort: text(body.effort, 20),
    command: text(body.command, 1000),
    ...(appearance ? { appearance } : {}),
  };
}

function remoteApi() {
  const runningAgent = (id) => (running.has(id) ? findAgent(id) : null);
  return {
    hello: () => ({ me: { name: me.name, appearance: me.appearance || null }, i18n: i18n.bundle() }),

    state: () => ({
      me: { name: me.name, appearance: me.appearance || null },
      offices: officeOrder,
      officeNames: Object.fromEntries([...new Set([...officeOrder, ...agents.map((a) => a.cwd)])].map((cwd) => [cwd, officeName(cwd)])),
      agents: agents.map(remoteAgent),
    }),

    async agent(id) {
      const agent = findAgent(id);
      if (!agent) return null;
      const on = running.has(id);
      if (on) await screens.settled(id);
      const menu = on ? screens.menu(id) : null;
      const tasks = (agent.tasks || []).filter((x) => !String(x.text).startsWith('<')).slice(0, 5);
      return {
        agent: remoteAgent(agent),
        screen: screens.text(id),
        menu,
        tool: on && (menu || waitingForUser.has(id) || attention.get(id) === 'approval') ? lastTool.get(id) || null : null,
        tasks,
        chat: agentChat(agent),
        usage: agentUsage(agent),
        canResume: !on && !!sessionFileOf(agent),
      };
    },

    // Escolhe a opção n do menu aberto: setas até ela, confere na tela e só então Enter.
    // text: a resposta digitada, quando a opção é a livre.
    choose(id, n, text) {
      return chooseMenuOption(id, n, text);
    },

    // Teclas soltas (setas, Esc, Enter...) e texto digitado, sem Enter no fim.
    keys(id, { key, text }) {
      const proc = running.get(id);
      if (!proc) return { error: 'notRunning' };
      let data = '';
      if (typeof key === 'string' && KEYS[key]) data = KEYS[key];
      else if (typeof text === 'string') data = text.replace(/[\x00-\x1f\x7f-\x9f]/g, '');
      if (!data) return { error: 'empty' };
      noteTyping(id, data);
      proc.write(data);
      if (key === 'enter' || key === 'esc') markSeen(id);
      return { ok: true };
    },

    // Um pedido novo, como se fosse digitado e enviado na janela. Inicia o agente se ele estiver fora.
    async message(id, rawText) {
      const agent = findAgent(id);
      if (!agent) return null;
      const text = cleanTask(rawText);
      if (!text) return { error: 'empty' };
      if (!running.has(id) && !mainWindow()) return { error: 'noWindow' };
      if (deliveringTo.has(id)) return { error: 'busy' };
      deliveringTo.add(id);
      try {
        const { error } = await deliverToAgent(agent, text);
        if (error) return { error };
      } finally {
        deliveringTo.delete(id);
      }
      markSeen(id);
      return { ok: true };
    },

    // Um pedaço de um arquivo mandado pelo celular. No último, devolve o caminho no Mac.
    upload(id, body) {
      if (!findAgent(id)) return null;
      return uploads().chunk(id, body);
    },

    async start(id, resume) {
      const agent = findAgent(id);
      if (!agent) return null;
      if (running.has(id)) return { ok: true };
      if (folderMissing(agent.cwd)) return { error: 'folderMissing' };
      if (!mainWindow()) return { error: 'noWindow' };
      // Não espera o agente ficar pronto: uma pergunta na abertura (confiar na pasta)
      // segura o início, e o celular precisa ver a tela para responder.
      sendMain('agent:autostart', id, { resume });
      for (let i = 0; i < 30 && !running.has(id); i++) await sleep(100);
      return running.has(id) ? { ok: true } : { error: 'notReady' };
    },

    stop(id) {
      if (!runningAgent(id)) return { ok: true };
      stopAgent(id);
      send('pty:exit', id, 0);
      return { ok: true };
    },

    // Opções do formulário de contratar e editar. A pasta não se escolhe no celular: o
    // agente novo entra num escritório que já existe.
    form: () => ({
      offices: phoneOffices().map((cwd) => ({ cwd, name: officeName(cwd) })),
      providers: PROVIDERS,
      models: { claude: MODELS, codex: providers.codexModels(codexHomes()) },
      efforts: EFFORTS,
      defaults: { provider: settings.defaultProvider || 'claude', model: settings.defaultModel || '', effort: settings.defaultEffort || '' },
    }),

    profile(id) {
      const agent = findAgent(id);
      if (!agent) return null;
      const a = publicAgent(agent);
      const fields = ['name', 'cwd', 'role', 'profession', 'instructions', 'appearance', 'provider', 'model', 'effort', 'command', 'parked'];
      return { ...Object.fromEntries(fields.map((k) => [k, a[k]])), office: officeName(a.cwd) };
    },

    // Contrata pelo celular. Como no app, o agente novo já começa trabalhando.
    async create(body) {
      const cwd = String(body.cwd || '');
      if (!phoneOffices().includes(cwd)) return { error: 'noOffice' };
      const fields = phoneAgentFields(body);
      if (!fields.name) return { error: 'noName' };
      if (!mainWindow()) return { error: 'noWindow' };
      const def = await createAgent({ ...fields, cwd, isolated: !!settings.worktreeDefault });
      send('agent:added', def);
      sendMain('agent:autostart', def.id);
      remoteAgentsChanged();
      return { ok: true, id: def.id };
    },

    // Só mexe no que o formulário do celular mostra: worktree e bloqueios ficam como estão.
    async update(id, body) {
      const agent = findAgent(id);
      if (!agent) return null;
      const fields = phoneAgentFields(body);
      if (!fields.name) return { error: 'noName' };
      // A phone that only knows the free text: a different text there means a custom profession.
      if (fields.role === undefined && agent.role && fields.profession.trim() !== professionOf(agent)) fields.role = '';
      const result = await updateAgent(id, fields);
      // Every window shows the change; one of them restarts the agent.
      const front = mainWindow();
      for (const w of windows.values()) sendTo(w.id, 'agent:updated', result.agent, result.needsRestart && w === front);
      remoteAgentsChanged();
      return { ok: true, restarted: result.needsRestart };
    },

    // The extensions in the phone's side menu: the ones running here. phone: it has a screen
    // there (phone.js); the others show as "only on the computer".
    extensions: () => ({
      ...phoneInstalledExtensions(),
      items: (extensionHost?.list() || [])
        // (not the one carrying the connection: the phone is already using it)
        .filter((e) => e.valid && e.active && e.id !== remoteLink?.ext)
        .map((e) => ({
          id: e.id,
          name: e.name,
          description: e.description,
          icon: e.icon,
          iconData: extIconData(e),
          phone: !!e.phone,
          official: !!extensionSources?.info(e.id)?.official,
        })),
    }),
    extEnable: (id, on) => {
      if (!extensionHost?.get(id)) return null;
      if (id === remoteLink?.ext) return { error: 'self' };
      return extensionHost.setEnabled(id, on);
    },
    extUninstall: (id) => {
      if (!extensionHost?.get(id)) return null;
      if (id === remoteLink?.ext) return { error: 'self' };
      return uninstallExtension(id);
    },
    // Updating Remote restarts it and drops the phones (they come back by themselves): answer first.
    extUpdate: async (id) => {
      if (!extensionHost?.get(id)) return null;
      if (id !== remoteLink?.ext) return extensionSources.update(id);
      if (!extensionSources.info(id)) return { error: 'notFromRepo' };
      setTimeout(() => extensionSources.update(id).catch((err) => console.warn('[remote] update', err.message)), 300);
      return { ok: true, restarting: true };
    },
    // The look runs in the background (it can update Remote itself, which drops the phones): the
    // phone follows it through the 'extensions' event and store.busy.
    extCheck: () => {
      extensionSources.refresh().catch((err) => console.warn('[remote] check updates', err.message));
      return { ok: true };
    },
    // The screen of one extension. have: the hash the phone has, to skip sending it again.
    extUi(id, have) {
      const files = extensionHost?.phoneFiles(id);
      if (!files) return { error: 'extOff' };
      const hash = crypto.createHash('sha256').update(JSON.stringify(files)).digest('hex').slice(0, 24);
      return have === hash ? { hash } : { hash, files };
    },
    extCall: (id, name, args) => callPhoneExt(id, name, args),
    // Adding extensions from a git repo, like the store on the computer.
    extPreview: (input, branch) => extensionSources.preview(input, branch),
    extInstall: (input, subdirs, branch) => extensionSources.install(input, subdirs, branch),
  };
}

// The phone's requests (from the Remote extension, ctx.remote.request) -> { status, data }.
let remoteDispatcher = null;
const remoteDispatch = (method, pathname, body) => (remoteDispatcher ||= createRemoteApi(remoteApi()))(method, pathname, body);


// ---------- Ciclo de vida ----------

function runSmoke() {
  const { win } = localWindow();
  const errors = [];
  const watch = (wc, label) =>
    wc.on('console-message', (e) => {
      if (e.level === 'error') errors.push(`${label}: ${e.message}`);
    });
  const finish = (result) => {
    process.stdout.write(`SMOKE ${result}\n`);
    app.exit(result === 'OK' ? 0 : 1);
  };
  setTimeout(() => finish('FAIL timeout'), 90000);
  watch(win.webContents, 'renderer');
  win.webContents.once('did-finish-load', () => {
    setTimeout(async () => {
      try {
        const ok = await win.webContents.executeJavaScript(`!!window.api && document.querySelectorAll('[data-i18n]').length > 0 && document.body.innerText.trim().length > 0`);
        if (!ok) return finish('FAIL renderer did not render');
        // The extensions come from their repo the first time: wait for them and for the window to load them.
        const fetched = await extensionsReady;
        if (fetched.errors?.length) return finish(`FAIL extensions repo: ${JSON.stringify(fetched.errors).slice(0, 400)}`);
        const loadedAll = await win.webContents.executeJavaScript(`(async () => {
          for (let i = 0; i < 100; i++) {
            if (document.querySelector('script[src^="mo-ext://workflows/renderer.js"]') && document.querySelectorAll('#activity-bar .activity-btn').length > 6) return true;
            await new Promise((r) => setTimeout(r, 200));
          }
          return false;
        })()`);
        if (!loadedAll) return finish('FAIL extensions from the repo did not load in the window');
        await new Promise((r) => setTimeout(r, 1000));
        // Bundled extensions: the window loaded them over mo-ext:// and a workflow runs end to end.
        const ext = await win.webContents.executeJavaScript(`(async () => {
          const list = await window.api.extensions.list();
          const wf = list.find((e) => e.id === 'workflows');
          if (!wf?.active || wf.error) return 'workflows not active ' + (wf?.error || '');
          if (!document.querySelector('script[src^="mo-ext://workflows/renderer.js"]')) return 'renderer.js not loaded';
          const cwd = ${JSON.stringify(SMOKE)};
          const done = new Promise((resolve) => window.api.extensions.onEvent((id, ch, st) => id === 'workflows' && st.state !== 'running' && resolve(st)));
          const [saved] = await window.api.extensions.invoke('workflows', 'save', [cwd, [{ name: 'smoke', steps: [{ type: 'shell', command: 'echo smoke-ok' }] }]]);
          await window.api.extensions.invoke('workflows', 'run', [cwd, saved.id]);
          const st = await done;
          if (st.state !== 'done' || !st.steps[0].output.includes('smoke-ok')) return 'run ' + JSON.stringify(st);
          if (!document.getElementById('convo-ext')) return 'no agent bar';
          const icon = [...document.querySelectorAll('#activity-bar .activity-top .activity-btn')].find((b) => b.title === 'Workflows');
          if (!icon) return 'no activity bar icon';
          if (!document.getElementById('activity-settings')) return 'no settings on the activity bar';
          icon.click();
          const view = document.getElementById('ext-view');
          if (view.classList.contains('hidden') || !view.querySelector('.ext-view-body').children.length) return 'view did not open';
          const sidebar = document.getElementById('sidebar');
          // The office switcher on the top bar picks the office, so the screen has no side bar of offices.
          if (sidebar.dataset.pane !== 'none') return 'workflows screen kept a side bar of offices';
          icon.click(); // the selected icon again: nothing changes
          if (view.classList.contains('hidden') || sidebar.dataset.pane !== 'none') return 'selected icon acted as a toggle';
          view.querySelector('.ext-view-close').click();
          if (!view.classList.contains('hidden')) return 'view did not close';
          if (sidebar.dataset.pane !== 'agents') return 'side bar did not go back to the employees';
          await window.api.extensions.setOption('workflows', 'agentBar', false);
          const off = (await window.api.extensions.list()).find((e) => e.id === 'workflows').options.agentBar === false;
          await window.api.extensions.setOption('workflows', 'agentBar', true);
          if (!off) return 'option not saved';
          // Open project ("bar": "top"): its buttons on the top bar, and Icons on moves them left.
          if (list.some((e) => e.id === 'open-project' && e.active)) {
            const wait = async (fn) => {
              for (let i = 0; i < 25 && !fn(); i++) await new Promise((r) => setTimeout(r, 200));
              return fn();
            };
            // Only its own buttons: other extensions put theirs there too.
            const own = () => document.querySelectorAll('#topbar-ext .activity-btn[data-ext="open-project"]').length;
            const onTop = () => own() === 2 && !document.getElementById('topbar-ext').hidden;
            if (!(await wait(onTop))) return 'open-project buttons not on the top bar';
            await window.api.extensions.setBar('open-project', 'activity');
            const onLeft = () => own() === 0 && document.querySelectorAll('#activity-bar .activity-btn[data-ext="open-project"]').length === 2;
            if (!(await wait(onLeft))) return 'open-project buttons did not leave the top bar';
            await window.api.extensions.setBar('open-project', 'top');
            if (!(await wait(onTop))) return 'open-project buttons did not come back to the top bar';
          }
          // The side bar: Extensions shows the list there; a click opens the details in the center.
          await new Promise((r) => setTimeout(r, 500));
          const paneBtn = (title) => [...document.querySelectorAll('#activity-bar .activity-top .activity-btn')].find((b) => b.title === title);
          if (!paneBtn('Employees')) return 'no Employees icon';
          paneBtn('Extensions').click();
          if (document.getElementById('sidebar').dataset.pane !== 'extensions') return 'side bar did not switch';
          if (!document.getElementById('convo').hidden) return 'conversation still shown with Extensions';
          if (document.getElementById('ext-view').classList.contains('hidden')) return 'no details with Extensions';
          const item = [...document.querySelectorAll('#side-extensions .store-item')].find((b) => b.textContent.includes('Workflows'));
          if (!item) return 'side bar does not list Workflows';
          item.click();
          await new Promise((r) => setTimeout(r, 500));
          const places = document.querySelectorAll('.store-places input').length;
          if (places < 3) return 'places in the store: ' + places;
          if (!document.querySelector('#ext-view .store-readme .store-md h2')) return 'README not shown';
          // An extension's own settings are on its details, with no button on the bars.
          if (document.querySelector('.store-settings')) return 'Workflows shows settings it does not have';
          const stayItem = [...document.querySelectorAll('#side-extensions .store-item')].find((b) => b.textContent.includes('Stay active'));
          if (!stayItem) return 'side bar does not list Stay active';
          stayItem.click();
          await new Promise((r) => setTimeout(r, 500));
          if (document.querySelectorAll('.store-settings-body[data-ext="stay-active"] input').length !== 1) return 'Stay active settings not shown';
          if (document.querySelector('.activity-btn[data-ext="stay-active"]')) return 'Stay active still has a button on a bar';
          ExtensionHost.closeView();
          paneBtn('Employees').click();
          if (document.getElementById('sidebar').dataset.pane !== 'agents') return 'side bar did not switch back';
          if (!document.getElementById('ext-view').classList.contains('hidden')) return 'extension screen still open with Employees';
          // The office map is an extension too: its icon opens the map on its own screen.
          const mapExt = (await window.api.extensions.list()).find((e) => e.id === 'office-map');
          if (!mapExt?.active || mapExt.error) return 'office map not active ' + (mapExt?.error || '');
          const mapBtn = paneBtn('Office map');
          if (!mapBtn) return 'no office map icon';
          mapBtn.click();
          await new Promise((r) => setTimeout(r, 300));
          if (!document.querySelector('#ext-view .om-root canvas')) return 'map did not open';
          if (!document.getElementById('convo').hidden) return 'conversation shown with the map';
          // No side bar of its own: the side bar hides instead of showing another item's list.
          if (sidebar.dataset.pane !== 'none' || getComputedStyle(sidebar).display !== 'none') return 'side bar shown with the map';
          paneBtn('Employees').click();
          if (document.querySelector('.om-root')) return 'map did not close';
          if (sidebar.dataset.pane !== 'agents' || getComputedStyle(sidebar).display === 'none') return 'employees not back';
          // Tasks is an extension: a card added keeps its office on the side list, the board shows it.
          const tasksExt = (await window.api.extensions.list()).find((e) => e.id === 'tasks');
          if (!tasksExt?.active || tasksExt.error) return 'tasks not active ' + (tasksExt?.error || '');
          const cards = await window.api.extensions.invoke('tasks', 'add', [cwd, 'smoke card']);
          const card = cards.find((c) => c.title === 'smoke card');
          if (!card) return 'card not added';
          await new Promise((r) => setTimeout(r, 300));
          if (!ExtensionHost.keptOffices().includes(cwd)) return 'office with a pending card not kept';
          const tasksBtn = paneBtn('Tasks');
          if (!tasksBtn) return 'no tasks icon';
          tasksBtn.click();
          await new Promise((r) => setTimeout(r, 300));
          if (sidebar.dataset.pane !== 'none') return 'tasks kept a side bar of offices';
          if (currentOfficeCwd() !== cwd) return 'office switcher not on the office: ' + currentOfficeCwd();
          if (document.getElementById('office-switch').hidden || !document.querySelector('#office-switch .os-name').textContent) return 'office switcher not shown';
          if (!document.querySelector('#ext-view #board-columns [data-column="todo"] .card')) return 'board did not show the card';
          if (!document.getElementById('convo').hidden) return 'conversation shown with the board';
          const hits = await window.api.searchHistory('smoke card');
          if (!hits.some((h) => h.ext === 'tasks' && h.cardId === card.id)) return 'card not found by the search';
          await window.api.extensions.invoke('tasks', 'delete', [cwd, card.id]);
          // Notes is an extension too: a note shows on its screen and keeps the office listed.
          const notesExt = (await window.api.extensions.list()).find((e) => e.id === 'notes');
          if (!notesExt?.active || notesExt.error) return 'notes not active ' + (notesExt?.error || '');
          const note = await window.api.extensions.invoke('notes', 'create', [cwd, '# smoke note']);
          await new Promise((r) => setTimeout(r, 300));
          if (ExtensionHost.keepers(cwd).length < 1) return 'office with a note not kept';
          paneBtn('Notes').click();
          await new Promise((r) => setTimeout(r, 300));
          if (sidebar.dataset.pane !== 'none') return 'notes kept a side bar of offices';
          if (!document.querySelector('#ext-view #notes-list .note-row')) return 'note not listed';
          if (!document.querySelector('#ext-view #notes-text .cm-editor')) return 'no editor';
          if (!ExtensionHost.agentMenuItems || !document.querySelector('#agent-menu .menu-ext')) return 'no extension items in the agent menu';
          await window.api.extensions.invoke('notes', 'delete', [cwd, note.id]);
          // Artifacts is an extension too: its screen lists the office's pages.
          const artExt = (await window.api.extensions.list()).find((e) => e.id === 'artifacts');
          if (!artExt?.active || artExt.error) return 'artifacts not active ' + (artExt?.error || '');
          paneBtn('Artifacts').click();
          await new Promise((r) => setTimeout(r, 500));
          // (the smoke office has no employees: the screen says there is no office to show)
          if (document.querySelector('#ext-view:not(.hidden) .ext-view-title')?.textContent !== 'Artifacts') return 'artifacts screen not shown';
          const listed = await window.api.extensions.invoke('artifacts', 'list', [cwd]);
          if (!Array.isArray(listed?.items)) return 'artifacts list failed ' + JSON.stringify(listed);
          // Employee of the month is an extension too (window part only).
          const eom = (await window.api.extensions.list()).find((e) => e.id === 'employee-of-the-month');
          if (!eom?.active || eom.error) return 'employee of the month not active ' + (eom?.error || '');
          paneBtn('Employee of the month').click();
          await new Promise((r) => setTimeout(r, 300));
          if (document.querySelector('#ext-view:not(.hidden) .ext-view-title')?.textContent !== 'Employee of the month') return 'ranking screen not shown';
          paneBtn('Employees').click();
          return 'OK';
        })()`);
        if (ext !== 'OK') return finish(`FAIL extensions: ${ext}`);
        if (!['add_task', 'list_tasks', 'update_task', 'move_task', 'delete_task', 'read_notes', 'edit_notes', 'open_page'].every((name) => mcpExtTools.some((tool) => tool.name === name))) {
          return finish('FAIL extensions: task or notes tools not in the MCP server');
        }
        // Remote (the phone access) is an extension too: it serves the app's API to the phones.
        const remoteExt = extensionHost.list().find((e) => e.id === 'remote');
        if (!remoteExt?.active || remoteExt.error) return finish(`FAIL remote not active ${remoteExt?.error || ''}`);
        if (remoteLink?.ext !== 'remote') return finish('FAIL remote did not serve the phone link');
        const hello = await remoteDispatch('GET', '/api/hello', {});
        if (hello.status !== 200 || !hello.data?.i18n?.strings) return finish('FAIL remote API hello');
        finish(errors.length ? `FAIL ${errors.join(' | ')}` : 'OK');
      } catch (err) {
        finish(`FAIL ${err.message}`);
      }
    }, 2500);
  });
}

const APP_ICON = path.join(__dirname, '..', 'build', 'icon.png');
const USAGE_REFRESH_MS = 15 * 60 * 1000;

const EXT_TYPES = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.html': 'text/html', '.glb': 'model/gltf-binary' };

function handleExtensionProtocol() {
  protocol.handle(EXT_SCHEME, async (req) => {
    let file = null;
    try {
      const u = new URL(req.url);
      file = extensionHost?.fileFor(u.host, decodeURIComponent(u.pathname.replace(/^\/+/, '')));
    } catch {}
    if (!file) return new Response('Not found', { status: 404 });
    try {
      // fs and not net.fetch: bundled extensions live inside the app's asar.
      const body = await fs.promises.readFile(file);
      const type = EXT_TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';
      return new Response(body, { headers: { 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' } });
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });
}

app.whenReady().then(async () => {
  // No `npm start` o app roda dentro do Electron, que tem o ícone dele; troca pelo nosso.
  if (process.platform === 'darwin' && fs.existsSync(APP_ICON)) app.dock?.setIcon(APP_ICON);
  dataDir = prepareDataDir(app.getPath('userData'));
  loadUi();
  loadSettings();
  updateKeepAwake();
  applyTheme();
  loadUsage();
  pages.handleProtocol(protocol, net);
  handleExtensionProtocol();
  await startHookServer();
  loadAgents();
  await startExtensions();
  buildMenus();
  openSavedWindows();
  reportStoreProblems();
  refreshUsage();
  // Sem agente respondendo (o Codex nunca responde aqui), os números ficariam parados.
  setInterval(refreshUsage, USAGE_REFRESH_MS);
  // Começa depois da janela carregar: a interface é quem inicia um agente que está fora.
  setTimeout(checkHours, 15000); // a interface precisa estar pronta para iniciar quem está fora
  setInterval(checkHours, HOURS_TICK_MS);
  setInterval(checkIdle, HOURS_TICK_MS);
  setInterval(deliverReplies, 3000);
  startUpdateCheck();
  if (SMOKE) runSmoke();
  // Not getAllWindows(): an extension's hidden window (Remote) is not the app's window.
  app.on('activate', () => {
    if (!localWindows().length) openSavedWindows();
  });
});

// kill -TERM (update.sh, scripts/linux/install.sh): quit normally, saving the state.
process.on('SIGTERM', () => app.quit());

app.on('second-instance', () => showWindow(localWindow()));

app.on('window-all-closed', () => {
  freezeOpenSessions();
  killAll();
  app.quit();
});

app.on('before-quit', () => {
  freezeOpenSessions();
  if (uiTimer) writeUi();
  killAll();
});
