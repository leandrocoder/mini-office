const { app, BrowserWindow, ipcMain, dialog, shell, Notification, powerSaveBlocker, protocol, net, safeStorage } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');

// Teste de abertura do build (scripts/package.js): roda num perfil temporário, abre a janela
// e a janela invisível do celular, confere se carregaram sem erro e sai.
const SMOKE = process.env.MINI_OFFICE_SMOKE || '';
if (SMOKE) app.setPath('userData', SMOKE);
const crypto = require('crypto');
const http = require('http');
const pty = require('node-pty');
const { execFile, execFileSync } = require('child_process');
const { describeHook, describePrompt, recentTasks, recentChat } = require('./activity');
const background = require('./background');
const mcp = require('./mcp');
const { openStore } = require('./store');
const { prepareDataDir } = require('./data-dir');
const providers = require('./providers');
const { MODELS, EFFORTS, PROVIDERS, providerOf } = providers;
const recurrence = require('./recurrence');
const workdir = require('./workdir');
const memory = require('./memory');
const usage = require('./usage');
const usageProbe = require('./usage-probe');
const i18n = require('./i18n');
const platform = require('./platform');
const screens = require('./screens');
const worktrees = require('./worktrees');
const tokens = require('./tokens');
const checkpoints = require('./checkpoints');
const triggers = require('./triggers');
const jira = require('./jira');
const prs = require('./prs');
const search = require('./search');
const mcpAccess = require('./mcp-access');
const toolRules = require('./tool-rules');
const skills = require('./skills');
const coordinator = require('./coordinator');
const { createRuns, lastAssistantText, clip } = require('./runs');
const { keysTo } = require('./menu');
const remote = require('./remote');
const { createUploads } = require('./uploads');
const { createRemoteUi } = require('./remote-ui');
const QRCode = require('qrcode');
const pages = require('./pages');
const { htmlFiles, createArtifactIndex } = require('./artifacts');

// O protocolo das páginas locais precisa ser registrado antes do app ficar pronto.
pages.registerScheme(protocol);
const { t } = i18n;

let settings = null; // carregado no app.whenReady (precisa do userData)
let dataDir = null; // <userData>/data: tudo que o app grava (ver data-dir.js)
const running = new Map(); // agentId -> pty
let agents = []; // definições persistidas
let offices = {}; // cwd -> { name, description, collapsed }: cada pasta é um escritório
let officeOrder = []; // ordem dos escritórios na lista (cwds)
let me = {}; // a pessoa que usa o app: { name, appearance }; vale para todos os escritórios
let projectNotes = {}; // cwd -> [{ id, author ('me' ou id do agente), authorName, text, createdAt, updatedAt }]
let boards = {}; // cwd -> [{ id, title, column, createdAt, hasDetails, recurrence }]; column = 'todo', 'done', 'me' ou id de um agente da pasta
let store = null;
let win = null;
const activity = new Map(); // agentId -> { emoji, text } enquanto trabalha
const attention = new Map(); // agentId -> 'reply' | 'approval' | 'question': esperando você (Dock e ícone na lista)
let viewingId = null; // agente aberto na interface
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
  agentCommand: 'claude {args}',
  codexCommand: 'codex {args}',
  customCommand: 'gemini -m {model}', // comando padrão de "Outra CLI"; cada agente pode ter o seu
  agentVisibility: 'all', // 'all' = todos os agentes do app; 'office' = só os da mesma pasta
  notesAccess: 'project', // notas que um agente pode ler e editar pelo MCP, ver NOTES_ACCESS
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
  keepAwake: false, // não deixa o Mac dormir com tarefa recorrente ou gatilho ativo
  remoteEnabled: false, // acesso pelo celular
  checkpoints: true, // foto da pasta de trabalho a cada pedido
  checkpointsKeep: 40,
  worktreeDefault: false, // agentes novos já em branch separado
  worktreeDir: '', // '' = dentro dos dados do app
  branchPrefix: 'mini-office/',
  prDraft: false,
};

const VISIBILITIES = ['all', 'office'];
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
  str('agentCommand');
  str('codexCommand');
  str('customCommand');
  str('defaultCwd');
  str('fontFamily');
  if (VISIBILITIES.includes(raw.agentVisibility)) out.agentVisibility = raw.agentVisibility;
  if (NOTES_ACCESS.includes(raw.notesAccess)) out.notesAccess = raw.notesAccess;
  else if (raw.notesAccess === 'team') out.notesAccess = 'project';
  if (PROVIDERS.includes(raw.defaultProvider)) out.defaultProvider = raw.defaultProvider;
  if (raw.defaultModel !== undefined) out.defaultModel = pick(raw.defaultModel, MODELS);
  if (raw.defaultEffort !== undefined) out.defaultEffort = pick(raw.defaultEffort, EFFORTS);
  num('fontSize', 9, 28);
  num('scrollback', 1000, 100000);
  bool('cursorBlink');
  bool('notifications');
  bool('dockBounce');
  bool('dockBadge');
  bool('remoteEnabled');
  bool('keepAwake');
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
  if (toolRules.migrate(offices, agents) || notesMoved) saveAgents();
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
  dialog.showMessageBox(win, {
    type: 'warning',
    message: t('store.recovered', { count: store.problems.length }),
    detail: t('store.recoveredDetail', { path: path.join(store.root, 'corrupt') }),
  });
}

function findAgent(id) {
  return agents.find((a) => a.id === id);
}

function publicAgent(a) {
  return {
    id: a.id,
    name: a.name,
    cwd: a.cwd,
    profession: a.profession || '',
    instructions: a.instructions,
    appearance: a.appearance || null,
    provider: providerOf(a),
    model: a.model || '',
    effort: a.effort || '',
    command: a.command || '',
    toolRules: a.toolRules || [],
    skills: a.skills || null,
    // Modelo e effort que ele tinha na outra ferramenta, para o formulário oferecer de volta.
    parked: Object.fromEntries(
      Object.entries(a.parked || {}).map(([provider, p]) => [provider, { model: p.model || '', effort: p.effort || '' }]),
    ),
    task: a.task || null,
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

// Texto que vai para --append-system-prompt ('' = nenhum).
function buildPersona(agent) {
  const profession = (agent.profession || '').trim();
  const instructions = (agent.instructions || '').trim();
  const lines = [t('persona.intro', { name: agent.name })];
  if (profession) lines.push(t('persona.profession', { profession }));
  if (hookPort && providerOf(agent) !== 'custom') lines.push(t('persona.team')); // a outra CLI não tem as ferramentas
  if (hookPort && providerOf(agent) !== 'custom' && isCoordinator(agent)) lines.push('', t('persona.coordinator'));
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
  'set_current_task',
  'open_page',
  // Só aparecem para o coordenador do escritório.
  'team_status',
  'read_screen',
  'answer_approval',
  'choose_option',
  'message_agent',
  'interrupt_agent',
  'call_user',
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
function hookSettings(agent, skillSession = {}) {
  const command = `curl -s -m 2 -o /dev/null -X POST -H 'Content-Type: application/json' --data-binary @- ${hookUrl(agent)} >/dev/null 2>&1 || true`;
  const hook = [{ hooks: [{ type: 'command', command }] }];
  const toolHook = [{ matcher: '*', hooks: [{ type: 'command', command }] }];
  // Servidores MCP da pasta que este agente não pode usar (dados do escritório).
  const { deny: mcpDeny = [], disabledMcpjsonServers } = mcpAccess.blockSettings(mcpAccess.deniedFor(offices[agent.cwd]?.mcpAccess, agent.id));
  // Bloqueios de ferramentas: os do escritório mais os do agente.
  const ruleDeny = toolRules.rulesFor(offices[agent.cwd], agent);
  const deny = [...new Set([...mcpDeny, ...ruleDeny, ...(skillSession.deny || [])])];
  return JSON.stringify({
    // As ferramentas da equipe não pedem aprovação: delegar é o trabalho delas.
    permissions: {
      allow: TEAM_TOOLS.map((name) => `mcp__mini-office__${name}`),
      ...(deny.length ? { deny } : {}),
      // Arquivos que você mandou pelo celular: o agente lê sem pedir licença.
      // A pasta de artefatos também: é onde ele salva as páginas do painel.
      additionalDirectories: [uploads().ensureDir(agent.id), ensureArtifactsDir(agent)],
    },
    ...(disabledMcpjsonServers ? { disabledMcpjsonServers } : {}),
    // Plugins e skills ligados ou desligados no escritório ou no agente (ver skills.js).
    ...(Object.keys(skillSession.enabledPlugins || {}).length ? { enabledPlugins: skillSession.enabledPlugins } : {}),
    ...(Object.keys(skillSession.skillOverrides || {}).length ? { skillOverrides: skillSession.skillOverrides } : {}),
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
// Timeline, relógio de horas, larguras dos painéis, aba aberta... Antes ficava no
// localStorage, que é binário e a pessoa não consegue abrir.

let uiFile = null;
let uiState = {};
let uiTimer = null;

function loadUi() {
  uiFile = path.join(dataDir, 'ui.json');
  try {
    const saved = JSON.parse(fs.readFileSync(uiFile, 'utf8'));
    uiState = saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
  } catch {
    uiState = {};
  }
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

ipcMain.on('ui:load', (e) => {
  e.returnValue = uiState;
});

// O relógio muda a cada 10 s: junta as mudanças antes de gravar.
ipcMain.on('ui:set', (_e, key, value) => {
  setUiValue(String(key), value);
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
}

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

// ---------- Skills e plugins ----------

const skillLibraryDir = () => path.join(dataDir, 'skills');
const agentSkillsDir = (agent) => path.join(dataDir, 'agent-skills', agent.id);
const agentSkills = (agent) => skills.effective(offices[agent.cwd], agent);

// Plugin local com as skills da biblioteca do agente e o que muda nos instalados.
function claudeSkills(agent) {
  try {
    return skills.claudeSession(agentSkills(agent), skillLibraryDir(), agentSkillsDir(agent));
  } catch (err) {
    console.warn('[skills] não montou o plugin', err.message);
    return {};
  }
}

// Copia para o Codex as skills da biblioteca que os agentes dele usam. Devolve os nomes.
function syncCodexSkills() {
  const names = agents.filter((a) => providerOf(a) === 'codex').flatMap((a) => agentSkills(a).library);
  try {
    return skills.syncCodex(skillLibraryDir(), [...codexHomes()], names);
  } catch (err) {
    console.warn('[skills] não copiou para o Codex', err.message);
    return [];
  }
}

const codexSkills = (agent) => skills.codexConfig(agentSkills(agent), syncCodexSkills());

// Modelo e effort escolhidos no formulário ('' = padrão da ferramenta).
const pick = (v, list) => (list.includes(v) ? v : '');

// resume = true continua a última sessão; senão começa uma nova.
function claudeArgs(agent, resume) {
  const args = ['-n', agent.name];
  if (agent.model) args.push('--model', agent.model);
  if (agent.effort) args.push('--effort', agent.effort);
  const skillSession = claudeSkills(agent);
  if (skillSession.pluginDir) args.push('--plugin-dir', skillSession.pluginDir);
  if (hookPort) args.push('--settings', hookSettings(agent, skillSession), '--mcp-config', mcpConfig(agent));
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
    skillsConfig: codexSkills(agent),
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
function startAgent(agent, cols, rows, { resume = false } = {}) {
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

  screens.open(agent.id, cols || 100, rows || 30);
  let startup = codex ? '' : null; // saída do Codex até ele avisar que está pronto
  const custom = providerOf(agent) === 'custom';
  if (custom) customState.set(agent.id, { lastOutput: 0, turnAt: 0 });
  proc.onData((data) => {
    if (running.get(agent.id) === proc) screens.write(agent.id, data);
    if (custom) customState.get(agent.id) && (customState.get(agent.id).lastOutput = Date.now());
    send('pty:data', agent.id, data);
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
    agentGone(agent.id);
    setActivity(agent.id, null);
    if (background.reset(agent.id)) sendBackground(agent.id);
    send('pty:exit', agent.id, exitCode);
  });

  running.set(agent.id, proc);
  background.baseline(agent.id, codex ? null : sessionFileOf(agent));
  sendBackground(agent.id);
  remoteAgentsChanged();
  return true;
}

function stopAgent(id) {
  const proc = running.get(id);
  if (!proc) return;
  running.delete(id);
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

function windowFocused() {
  return !!win && !win.isDestroyed() && win.isFocused();
}

function focusAgent(id) {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  send('agent:focus', id);
}

// Modo foco: até essa hora, sem pulo no Dock nem notificação. Não é salvo: reabrir o app desliga.
let quietUntil = 0;

ipcMain.handle('alerts:quiet', (_e, minutes) => {
  const n = Number(minutes);
  quietUntil = n > 0 ? Date.now() + Math.min(n, 24 * 60) * 60000 : 0;
  return quietUntil;
});
ipcMain.handle('alerts:quietUntil', () => (Date.now() < quietUntil ? quietUntil : 0));

// O agente parou para esperar você: pedido de aprovação/pergunta (urgent) ou resposta nova (kind 'reply').
function requestAttention(agent, { kind, urgent, body }) {
  const id = agent.id;
  // Você já está olhando para ele: não precisa avisar.
  if (windowFocused() && viewingId === id) return;
  const already = attention.has(id);
  // Um pedido de aprovação vale mais que a resposta nova que já estava marcada.
  if (already && !(urgent && attention.get(id) === 'reply')) return;
  attention.set(id, kind);
  updateBadge();
  send('agent:attention', id, kind);
  if (already) return; // já avisou no Dock e na notificação

  if (windowFocused()) return; // com a janela na frente, basta a bolinha na lista
  if (Date.now() < quietUntil) return; // modo foco: só a bolinha na lista e o número no Dock
  // 'critical' pula até o app ganhar foco; 'informational' pula uma vez.
  if (settings.dockBounce) app.dock?.bounce(urgent ? 'critical' : 'informational');
  if (settings.notifications) notify(id, agent.name, body, { approval: kind === 'approval' });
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
  checkBackground(agent);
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
        // O coordenador do escritório cuida disso; você só é chamado se ele não resolver.
        if (handToCoordinator(agent, kind)) break;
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
    case 'PreToolUse':
      // Pergunta com opções (AskUserQuestion): também é com o coordenador.
      if (ASKS_USER.has(event.tool_name) && !event.agent_id) {
        clearAttention(agentId);
        setTimeout(() => waitingForUser.has(agentId) && handToCoordinator(agent, 'question'), 1500);
        break;
      }
      clearAttention(agentId);
      break;
    case 'UserPromptSubmit':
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
  noteFree(id, event);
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
      const prompt = String(event.prompt || '');
      if (prompt.includes(DELEGATION_MARK)) delegatedNow.add(id);
      else if (!prompt.trimStart().startsWith('<')) delegatedNow.delete(id); // pedido seu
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
  if (kind && agent && tellCoordinator(agent, { type: 'stuck', kind })) return;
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
async function chooseMenuOption(id, n) {
  const proc = running.get(id);
  if (!proc) return { error: 'notRunning' };
  await screens.settled(id);
  const menu = screens.menu(id);
  if (!menu) return { error: 'noMenu' };
  if (!menu.options.some((o) => o.n === n)) return { error: 'noOption' };
  const keys = keysTo(menu, n);
  if (keys) {
    proc.write(keys);
    await sleep(MENU_STEP_MS + 40 * Math.abs(n - menu.selected));
    await screens.settled(id);
    if (screens.menu(id)?.selected !== n || running.get(id) !== proc) return { error: 'menuMoved' };
  }
  proc.write('\r');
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

// ---------- Coordenador do escritório ----------
// Um agente escolhido nos detalhes do escritório cuida dos outros: recebe os pedidos de
// aprovação e as perguntas deles (em vez de você), os alertas de travado e, de tempos em
// tempos, uma ronda com a equipe e o quadro. Ele responde pelas ferramentas de coordenador.
// Se ele não resolver em ESCALATE_MS, ou não puder (está esperando você), você é chamado.

const ESCALATE_MS = 5 * 60 * 1000;
const coordinatorInbox = new Map(); // coordenadorId -> [itens]
const handedOver = new Map(); // agentId -> { at, notified, kind }: pedido que o coordenador recebeu
const freeSince = new Map(); // agentId -> desde quando está sem pedido
const lastRound = new Map(); // cwd -> { at, digest }

function coordinatorOf(cwd) {
  const config = coordinator.cleanConfig(offices[cwd]?.coordinator);
  const agent = config && findAgent(config.agentId);
  return agent && agent.cwd === cwd && providerOf(agent) !== 'custom' ? { config, agent } : null;
}

const isCoordinator = (agent) => !!agent && coordinatorOf(agent.cwd)?.agent.id === agent.id;

function noteFree(id, event) {
  if (event.agent_id) return;
  if (event.hook_event_name === 'Stop' || event.hook_event_name === 'SessionStart') freeSince.set(id, Date.now());
  else if (event.hook_event_name === 'UserPromptSubmit') freeSince.delete(id);
}

// Põe o item na caixa do coordenador da pasta. Devolve false se não há quem receba.
function tellCoordinator(agent, item) {
  const c = coordinatorOf(agent.cwd);
  if (!c || c.agent.id === agent.id || waitingForUser.has(c.agent.id) || folderMissing(c.agent.cwd)) return false;
  const screen = screens.text(agent.id, 80);
  const full = {
    agentId: agent.id,
    name: agent.name,
    task: agent.task?.title || agent.tasks?.[0]?.text || '',
    screen: screen ? coordinator.screenTail(screen.lines) : '',
    ...item,
  };
  // Um pedido novo do mesmo agente substitui o anterior que ainda não foi entregue.
  const list = (coordinatorInbox.get(c.agent.id) || []).filter((x) => !(x.agentId === agent.id && x.type === full.type));
  coordinatorInbox.set(c.agent.id, [...list, full]);
  return true;
}

// Pedido de aprovação ou pergunta de alguém do escritório. Devolve true se o coordenador cuida.
function handToCoordinator(agent, kind) {
  const c = coordinatorOf(agent.cwd);
  if (!c?.config.approvals) return false;
  if (handedOver.has(agent.id)) return true; // já com ele
  const menu = screens.menu(agent.id);
  if (!tellCoordinator(agent, { type: kind, tool: lastTool.get(agent.id) || null, menu })) return false;
  handedOver.set(agent.id, { at: Date.now(), notified: false, kind });
  return true;
}

// Retrato da equipe (sem o coordenador) e do quadro, para a ronda e para team_status.
function officeSnapshot(cwd, exceptId) {
  const columnName = (col) =>
    col === 'todo' ? 'To do' : col === 'done' ? 'Done' : col === 'me' ? `${me.name} (the user)` : findAgent(col)?.name || col;
  const time = (iso) => (iso ? Date.parse(iso) || null : null);
  return {
    now: Date.now(),
    agents: agents
      .filter((a) => a.cwd === cwd && a.id !== exceptId)
      .map((a) => ({
        id: a.id,
        name: a.name,
        profession: a.profession || '',
        inOffice: running.has(a.id),
        doing: running.has(a.id) && openTurns.has(a.id) ? activity.get(a.id)?.text || '' : '',
        waiting: waitingForUser.has(a.id),
        stuck: stuck.get(a.id) || null,
        idleSince: running.has(a.id) && !openTurns.has(a.id) ? freeSince.get(a.id) || null : null,
        card: a.task?.title || '',
      })),
    cards: (boards[cwd] || []).map((c) => ({
      id: c.id,
      title: c.title,
      column: c.column,
      columnName: columnName(c.column),
      startedAt: time(c.startedAt),
      runState: c.run?.state || null,
    })),
  };
}

// Entrega a caixa de entrada quando o coordenador está livre. Pedidos de aprovação o
// chamam ao escritório se estiver fora; a ronda só vai para quem está no escritório.
let deliveringCoordinator = false;
async function deliverToCoordinators() {
  if (deliveringCoordinator) return;
  deliveringCoordinator = true;
  try {
    for (const [coordId, items] of [...coordinatorInbox]) {
      const coord = findAgent(coordId);
      // Pedidos já resolvidos (alguém respondeu na tela) não vão mais.
      const live = items.filter((x) => x.type === 'round' || x.type === 'stuck' || waitingForUser.has(x.agentId));
      if (!coord || !isCoordinator(coord) || !live.length) {
        coordinatorInbox.delete(coordId);
        continue;
      }
      if (waitingForUser.has(coordId)) continue;
      if (!live.some((x) => x.type !== 'round') && !running.has(coordId)) {
        coordinatorInbox.delete(coordId);
        continue;
      }
      if (running.has(coordId) && !freeForRecurring(coordId)) continue;
      coordinatorInbox.delete(coordId);
      deliveringTo.add(coordId);
      try {
        const { error } = await deliverToAgent(coord, cleanTask(coordinator.formatInbox(live)));
        if (error) coordinatorInbox.set(coordId, [...live, ...(coordinatorInbox.get(coordId) || [])]);
        else openTurns.set(coordId, Date.now());
      } finally {
        deliveringTo.delete(coordId);
      }
    }
  } finally {
    deliveringCoordinator = false;
  }
}

// Ronda: de tempos em tempos, se há algo para olhar e a situação mudou desde a última.
function coordinatorRounds() {
  const now = Date.now();
  for (const cwd of Object.keys(offices)) {
    const c = coordinatorOf(cwd);
    if (!c || !c.config.everyMinutes || !running.has(c.agent.id)) continue;
    const last = lastRound.get(cwd);
    if (last && now - last.at < c.config.everyMinutes * 60000) continue;
    const snapshot = officeSnapshot(cwd, c.agent.id);
    const digest = coordinator.digest(snapshot);
    lastRound.set(cwd, { at: now, digest });
    if (!coordinator.issues(snapshot).length || digest === last?.digest) continue;
    const list = (coordinatorInbox.get(c.agent.id) || []).filter((x) => x.type !== 'round');
    coordinatorInbox.set(c.agent.id, [...list, { type: 'round', snapshot }]);
  }
}

// O coordenador não resolveu a tempo: chama você como antes.
function escalateHandedOver() {
  const now = Date.now();
  for (const [id, h] of [...handedOver]) {
    const agent = findAgent(id);
    if (!agent || !running.has(id) || !waitingForUser.has(id)) {
      handedOver.delete(id);
      continue;
    }
    const coord = coordinatorOf(agent.cwd)?.agent;
    const blocked = !coord || waitingForUser.has(coord.id);
    if (h.notified || (!blocked && now - h.at < ESCALATE_MS)) continue;
    h.notified = true;
    requestAttention(agent, { kind: h.kind, urgent: true, body: t('coordinator.escalated', { name: coord?.name || '?' }) });
  }
}

setInterval(() => {
  coordinatorRounds();
  escalateHandedOver();
  deliverToCoordinators();
}, 5000).unref?.();

// Alguém do escritório que o coordenador pode comandar.
function teamMate(me, agentId) {
  const target = findAgent(String(agentId || ''));
  if (!target || target.cwd !== me.cwd || target.id === me.id) throw new Error('No colleague with this id in your office. Use team_status to get the ids.');
  return target;
}

function coordinatorTools(me) {
  const idParam = { agent_id: { type: 'string', description: 'The colleague id, from team_status.' } };
  return [
    {
      name: 'team_status',
      description:
        'Coordinator only. Snapshot of your office: each colleague (in or out of the office, what they are doing, waiting for an answer, stuck, free since when, current card) and every open card on the board with its column and state.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      run: async () => coordinator.formatRound(officeSnapshot(me.cwd, me.id)),
    },
    {
      name: 'read_screen',
      description: "Coordinator only. The last lines of a colleague's terminal, plus the options of any menu open on it.",
      inputSchema: {
        type: 'object',
        properties: { ...idParam, lines: { type: 'number', description: 'How many lines, default 60, max 300.' } },
        required: ['agent_id'],
        additionalProperties: false,
      },
      run: async ({ agent_id, lines }) => {
        const target = teamMate(me, agent_id);
        if (!running.has(target.id)) return `${target.name} is out of the office.`;
        const n = Math.min(Math.max(Number(lines) || 60, 5), 300);
        const screen = screens.text(target.id, n);
        const menu = screens.menu(target.id);
        const options = menu?.options?.length ? `\n\nOpen menu:\n${menu.options.map((o) => `${o.n}. ${o.label}`).join('\n')}` : '';
        const pending = waitingForUser.has(target.id) ? `\n\n${target.name} is waiting for an answer.` : '';
        return `${coordinator.screenTail(screen?.lines || [], n)}${options}${pending}`;
      },
    },
    {
      name: 'answer_approval',
      description:
        'Coordinator only. Answer a permission request a colleague is showing: allow true picks "Yes", false picks "No" (they stop and wait; then tell them what to do with message_agent). Deny anything destructive, irreversible, outside the project or touching secrets, and use call_user when unsure.',
      inputSchema: {
        type: 'object',
        properties: { ...idParam, allow: { type: 'boolean' }, reason: { type: 'string', description: 'One line on why, kept in the timeline.' } },
        required: ['agent_id', 'allow'],
        additionalProperties: false,
      },
      run: async ({ agent_id, allow, reason }) => {
        const target = teamMate(me, agent_id);
        const tool = lastTool.get(target.id)?.tool || '';
        const result = await answerApproval(target.id, !!allow);
        if (result.error) throw new Error(`Could not answer (${result.error}). Look with read_screen; the request may be gone or be a question (use choose_option).`);
        handedOver.delete(target.id);
        send('coordinator:acted', { coordinator: me.id, agent: target.id, action: allow ? 'allow' : 'deny', reason: clip(String(reason || tool), 200) });
        return `${allow ? 'Allowed' : 'Denied'} for ${target.name}.`;
      },
    },
    {
      name: 'choose_option',
      description: 'Coordinator only. Pick option number n of the menu open on a colleague\'s screen (questions, plan approval, multiple choice). See the options with read_screen.',
      inputSchema: {
        type: 'object',
        properties: { ...idParam, option: { type: 'number', description: 'The option number shown on screen.' } },
        required: ['agent_id', 'option'],
        additionalProperties: false,
      },
      run: async ({ agent_id, option }) => {
        const target = teamMate(me, agent_id);
        const result = await chooseMenuOption(target.id, Number(option));
        if (result.error) throw new Error(`Could not choose (${result.error}). Look with read_screen.`);
        handedOver.delete(target.id);
        send('coordinator:acted', { coordinator: me.id, agent: target.id, action: 'option', reason: String(option) });
        return `Chose option ${option} for ${target.name}.`;
      },
    },
    {
      name: 'message_agent',
      description:
        'Coordinator only. Type a message to a colleague as a new request, as if from the user (guidance, a nudge, an answer to a question asked in plain text). Not while a menu is open: use choose_option or answer_approval first.',
      inputSchema: {
        type: 'object',
        properties: { ...idParam, text: { type: 'string' } },
        required: ['agent_id', 'text'],
        additionalProperties: false,
      },
      run: async ({ agent_id, text }) => {
        const target = teamMate(me, agent_id);
        const message = cleanTask(text);
        if (!message) throw new Error('The message is empty.');
        if (deliveringTo.has(target.id)) throw new Error(`${target.name} is receiving something else right now. Try again in a moment.`);
        deliveringTo.add(target.id);
        try {
          const { error } = await deliverToAgent(target, t('coordinator.message', { name: me.name, text: message }));
          if (error) throw new Error(`Not delivered (${error}).`);
          openTurns.set(target.id, Date.now());
        } finally {
          deliveringTo.delete(target.id);
        }
        return `Delivered to ${target.name}.`;
      },
    },
    {
      name: 'interrupt_agent',
      description: 'Coordinator only. Press Esc on a colleague\'s terminal to stop what they are doing (for a loop or a wrong path). Then use message_agent to redirect them.',
      inputSchema: { type: 'object', properties: idParam, required: ['agent_id'], additionalProperties: false },
      run: async ({ agent_id }) => {
        const target = teamMate(me, agent_id);
        const proc = running.get(target.id);
        if (!proc) return `${target.name} is out of the office.`;
        proc.write('\x1b');
        resetStuck(target.id);
        send('coordinator:acted', { coordinator: me.id, agent: target.id, action: 'interrupt', reason: '' });
        return `Interrupted ${target.name}.`;
      },
    },
    {
      name: 'call_user',
      description:
        'Coordinator only. Call the user (notification and a dot in the list) for something only they can decide: a risky approval, a product decision, missing access. Say what you need in one or two lines.',
      inputSchema: {
        type: 'object',
        properties: { message: { type: 'string' }, agent_id: { type: 'string', description: 'Optional: the colleague this is about; the user is called on them.' } },
        required: ['message'],
        additionalProperties: false,
      },
      run: async ({ message, agent_id }) => {
        const about = agent_id ? teamMate(me, agent_id) : me;
        const h = handedOver.get(about.id);
        if (h) h.notified = true;
        attention.delete(about.id); // a chamada do coordenador vale mais que o aviso anterior
        requestAttention(about, { kind: 'question', urgent: true, body: `${me.name}: ${clip(cleanTask(message), 300)}` });
        return 'The user was called. Go on with other work or end your turn.';
      },
    },
  ];
}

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
    profession: a.profession || '',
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

  // A tarefa vira um card na coluna do colega, que muda de estado sozinho enquanto ele trabalha.
  const message = t('delegate.message', { mark: DELEGATION_MARK, name: sender.name, task });
  const card = addDelegatedCard(sender, target, task);
  const run = runs.add(target.id, { message, cardId: card.id, cwd: target.cwd, replyTo: wantsReply ? sender.id : null, task });
  const { error, wasRunning } = await deliverToAgent(target, message);
  if (error) {
    runs.remove(target.id, run);
    deleteCard(target.cwd, card.id);
    pushBoard(target.cwd);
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
  return `Delivered to ${target.name}${started}. It starts right away and shows as a card on the board.${reply} Tell the user you passed this on to ${target.name}.`;
}

// Card da tarefa passada, na coluna do colega, já iniciado.
function addDelegatedCard(sender, target, task) {
  const firstLine = task.split('\n').find((l) => l.trim()) || task;
  const card = {
    id: crypto.randomUUID(),
    title: cleanCardTitle(firstLine.length > 120 ? `${firstLine.slice(0, 117).trimEnd()}…` : firstLine),
    column: target.id,
    createdAt: new Date().toISOString(),
    startedAt: new Date().toISOString(),
    from: sender.name,
    run: { state: 'queued', at: new Date().toISOString() },
  };
  if (task.length > card.title.length) {
    store.writeDetails(card.id, task);
    card.hasDetails = true;
  }
  saveBoard(target.cwd, [...(boards[target.cwd] || []), card]);
  pushBoard(target.cwd);
  return card;
}

// ---------- Execuções acompanhadas (card e resposta do send_task) ----------

const runs = createRuns();
const REPLY_MARK = '[Mini Office reply]';
const replies = []; // { to, from, task, text, at }: respostas esperando quem pediu ficar livre
const REPLY_DROP_MS = 60 * 60 * 1000; // quem pediu não voltou ao escritório em 1 h: desiste
const REPLY_READ_DELAY_MS = 1500; // o Stop chega antes de o histórico ter a última resposta

function setCardRun(cwd, cardId, state, extra = {}) {
  const card = (boards[cwd] || []).find((c) => c.id === cardId);
  if (!card) return;
  card.run = { ...extra, state, at: new Date().toISOString() };
  saveAgents();
  pushBoard(cwd);
}

function trackRuns(agent, event) {
  if (event.agent_id) return; // subagente
  const id = agent.id;
  switch (event.hook_event_name) {
    case 'UserPromptSubmit': {
      const run = runs.prompt(id, event.prompt);
      if (run?.cardId) setCardRun(run.cwd, run.cardId, 'running');
      break;
    }
    case 'Notification':
      if (!/waiting for your input/i.test(event.message || '')) {
        const run = runs.waiting(id, true);
        if (run?.cardId) setCardRun(run.cwd, run.cardId, 'waiting');
      }
      break;
    case 'PreToolUse': {
      const run = ASKS_USER.has(event.tool_name) ? runs.waiting(id, true) : runs.waiting(id, false);
      if (run?.cardId) setCardRun(run.cwd, run.cardId, run.state);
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
  const ender = findAgent(agentId);
  // Tokens gastos entre o pedido entrar e acabar, na sessão atual do agente.
  const file = ender && sessionFileOf(ender);
  const spent = run.startedAt && file ? tokens.sum(tokens.readUsage(file), run.startedAt - 1000).tokens : null;
  if (run.cardId) setCardRun(run.cwd, run.cardId, state, spent ? { tokens: spent } : {});
  if (run.cardId && state === 'review') passCardOn(agentId, run, lastMessage);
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

// Passagem de bastão: o card vai para a próxima etapa com a última resposta de quem terminou.
// A entrega em si fica para o tique dos cards (handoffNote), que espera o próximo ficar livre.
function passCardOn(agentId, run, lastMessage) {
  const find = () => (boards[run.cwd] || []).find((c) => c.id === run.cardId);
  const card = find();
  if (!card?.handoff?.length || card.column !== agentId || card.recurrence || card.trigger) return;
  setTimeout(() => {
    const c = find();
    if (!c?.handoff?.length || c.column !== agentId) return;
    const ender = findAgent(agentId);
    const [next, ...rest] = cleanHandoff(run.cwd, c.handoff);
    if (!next) {
      delete c.handoff;
      return saveAgents();
    }
    const said = typeof lastMessage === 'string' && lastMessage.trim() ? lastMessage : ender ? lastAssistantText(sessionFileOf(ender)) : '';
    if (rest.length) c.handoff = rest;
    else delete c.handoff;
    moveCard(run.cwd, c.id, next);
    if (next !== 'me') c.handoffNote = t('handoff.note', { name: ender?.name || '?', reply: clip(said) || t('delegate.replyEmpty') });
    c.from = ender?.name || c.from;
    saveAgents();
    pushBoard(run.cwd);
  }, REPLY_READ_DELAY_MS);
}

async function runHandoffCard(cwd, card, target) {
  const delivery = deliverCard(card, target, card.handoffNote);
  pushBoard(cwd);
  const error = await delivery.catch(() => 'failed');
  if (error === 'waiting') return pushBoard(cwd); // tenta de novo quando ele liberar
  if (!error) card.startedAt = new Date().toISOString();
  else if (settings.notifications) notify(target.id, target.name, t(`board.startError.${error}`, { name: target.name }));
  delete card.handoffNote; // com erro, o card fica na coluna dele para você iniciar
  saveAgents();
  pushBoard(cwd);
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
  if (!wasRunning) send('agent:autostart', target.id); // a interface cria o terminal e inicia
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

// Recado do painel do escritório: entra como um pedido seu no campo do agente.
// Só para quem está no escritório e não está esperando você responder algo.
ipcMain.handle('agents:say', async (_e, id, rawText) => {
  const target = findAgent(id);
  const text = cleanTask(String(rawText || ''));
  if (!target || !text) return { error: 'empty' };
  if (!running.has(target.id)) return { error: 'away' };
  if (waitingForUser.has(target.id)) return { error: 'waiting' };
  if (deliveringTo.has(target.id)) return { error: 'busy' };
  deliveringTo.add(target.id);
  try {
    const { error } = await deliverToAgent(target, text);
    if (!error) openTurns.set(target.id, Date.now());
    return { error: error || null };
  } finally {
    deliveringTo.delete(target.id);
  }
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
    ...(isCoordinator(me) ? coordinatorTools(me) : []),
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
      name: 'add_task',
      description:
        "Add a task card to your office's task board (To do column) without starting it. Use it to plan work the user will start later. Keep the title short and put all the context in details, since whoever starts the card does not see this conversation. Returns the new card id.",
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Short card title.' },
          details: { type: 'string', description: 'Optional. Everything needed to do the task, in Markdown.' },
        },
        required: ['title'],
        additionalProperties: false,
      },
      run: ({ title, details }) => addTaskCard(me, title, details),
    },
    {
      name: 'list_tasks',
      description:
        "List the cards on your office's task board, in board order. Each card has id, title, column (id and name), details (Markdown, empty if none), createdAt, startedAt (when it was delivered to an agent, if ever) and recurrence (if it repeats). Also returns the board's columns: \"todo\" (To do), \"me\" (the user), one per agent of the office (column id = agent id), and \"done\" (Done). Use the ids from here with update_task, move_task and delete_task.",
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      run: () => JSON.stringify(listTaskCards(me), null, 1),
    },
    {
      name: 'update_task',
      description:
        "Edit a card on your office's task board. Pass the card id and at least one of title or details. A field you leave out stays as it is; details set to an empty string removes them. Does not move or start the card. Cards that come from Jira (they have a jira field in list_tasks) are read-only and can't be edited.",
      inputSchema: {
        type: 'object',
        properties: {
          card_id: { type: 'string', description: 'The card id, from list_tasks or add_task.' },
          title: { type: 'string', description: 'Optional. New short title.' },
          details: { type: 'string', description: 'Optional. New details in Markdown, replacing the old ones. Empty string removes them.' },
        },
        required: ['card_id'],
        additionalProperties: false,
      },
      run: ({ card_id, title, details }) => updateTaskCard(me, card_id, { title, details }),
    },
    {
      name: 'move_task',
      description:
        "Move a card to another column of your office's task board, at the end of that column. Columns: \"todo\" (To do), \"done\" (Done), \"me\" (assigned to the user), or an agent id from list_tasks to assign it to that agent. Moving to an agent column does not start the task, the user starts it from the board. Use \"done\" when the work is finished. A card that comes from Jira also moves its Jira issue: To do -> To Do, an agent or the user -> In Progress, Done -> the office's review status (In Review).",
      inputSchema: {
        type: 'object',
        properties: {
          card_id: { type: 'string', description: 'The card id, from list_tasks or add_task.' },
          column: { type: 'string', description: 'Target column id: "todo", "done", "me" or an agent id of this office.' },
        },
        required: ['card_id', 'column'],
        additionalProperties: false,
      },
      run: ({ card_id, column }) => moveTaskCard(me, card_id, column),
    },
    {
      name: 'delete_task',
      description:
        "Delete a card from your office's task board for good, details included. Use it for cards that are wrong or replaced by another one. For finished work, prefer move_task to \"done\". Cards that come from Jira can't be deleted.",
      inputSchema: {
        type: 'object',
        properties: { card_id: { type: 'string', description: 'The card id, from list_tasks or add_task.' } },
        required: ['card_id'],
        additionalProperties: false,
      },
      run: ({ card_id }) => deleteTaskCard(me, card_id),
    },
    {
      name: 'read_notes',
      description:
        "Read the notes of your office in Mini Office. Each office has a list of notes, each one written by someone (you, another agent or the user). With no arguments it returns all notes of your office with their ids and authors. Pass note_id to read only one, or folder to read another office (if the user allows it in the settings).",
      inputSchema: notesSchema(false),
      run: (args) => readNotes(me, args),
    },
    {
      name: 'edit_notes',
      description:
        "Write notes in your office in Mini Office. Without note_id it creates a new note, with you as the author (the first line works as the title). With note_id (from read_notes) it changes that note: mode \"append\" adds to the end without touching the rest, \"replace\" writes the whole text, and an empty text with \"replace\" deletes the note. Prefer a new note for a new subject. Only change notes written by someone else, or notes of another office (passing its exact folder), when the user clearly asked for it. What you can edit depends on the user's settings: if it is not allowed, the call fails and you should tell the user.",
      inputSchema: notesSchema(true),
      run: (args) => editNotes(me, args),
    },
    {
      name: 'set_current_task',
      description:
        "Set the current task tag of an agent: the short label (and optional link) shown under the agent's name in Mini Office, telling the user what it is working on. With no agent_id it sets your own. Pass text and/or url; both empty clears the tag. This only changes the label, it does not send or start anything. Only set another agent's tag when the user asked for it.",
      inputSchema: {
        type: 'object',
        properties: {
          agent_id: { type: 'string', description: 'Optional. The agent id, from list_agents. Leave it out to set your own.' },
          text: { type: 'string', description: 'Short label, up to 60 characters (e.g. a ticket key and title).' },
          url: { type: 'string', description: 'Optional. Link for the task (ticket, PR). Must be http(s) or a domain.' },
        },
        additionalProperties: false,
      },
      run: (args) => setCurrentTask(me, args),
    },
    {
      name: 'open_page',
      description:
        `Open a local HTML file in the Artifacts panel on the right side of your terminal in Mini Office, so the user can see it next to your session. Use it for small HTML pages you made to report on a task (a summary, a table, a chart). Save the pages you make in your artifacts folder, ${ensureArtifactsDir(me)}, never in a temp folder: the user finds them there later in the Artifacts panel. The panel reloads by itself when the file or the files next to it change, so you can keep updating it. Scripts and styles work, links to the web open in the browser. Relative paths are resolved from your project folder.`,
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Path of the .html file (absolute, relative to your project folder, or ~/...).' },
        },
        required: ['path'],
        additionalProperties: false,
      },
      run: ({ path: file }) => openPage(me, file),
    },
  ];
}

// ---------- Páginas no painel da direita ----------

function openPage(agent, input) {
  const file = pages.resolvePage(input, agent.cwd, os.homedir());
  const url = pages.allow(file);
  pages.watch(agent.id, file, (id) => send('page:changed', id));
  try {
    artifactsHub().noteOpened({ file, name: path.basename(file), agentId: agent.id, office: agent.cwd });
  } catch {}
  send('page:open', agent.id, { url, file, name: path.basename(file) });
  return `Opened ${file} in the page panel.`;
}

ipcMain.handle('page:openFile', (_e, id, input) => {
  const agent = agents.find((a) => a.id === id);
  if (!agent) return { error: 'agent not found' };
  try {
    return { message: openPage(agent, input) };
  } catch (err) {
    return { error: err.message };
  }
});

ipcMain.on('page:close', (_e, id) => pages.unwatch(id));

// Artefatos do escritório: as páginas locais das pastas de artefatos e as publicadas no
// claude.ai pelas sessões dos agentes, juntas no índice (ver artifacts.js).
let artifactIndex = null;
const artifactsHub = () => (artifactIndex ||= createArtifactIndex(path.join(dataDir, 'artifacts.json')));

async function officeArtifacts(cwd) {
  const root = path.join(dataDir, 'artifacts');
  const locals = [];
  let folders = [];
  try {
    folders = fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory());
  } catch {}
  for (const folder of folders) {
    const owner = agents.find((a) => a.id === folder.name);
    for (const f of htmlFiles(path.join(root, folder.name))) locals.push({ ...f, agentId: folder.name, office: owner?.cwd });
  }
  const sessions = agents
    .filter((a) => providerOf(a) === 'claude')
    .flatMap((a) => agentSessionFiles(a).map((file) => ({ file, agentId: a.id, office: a.cwd })));
  const index = artifactsHub();
  await index.refresh({ locals, sessions });
  return index.list(cwd);
}

ipcMain.handle('artifacts:office', async (_e, cwd) => {
  try {
    return { items: await officeArtifacts(cwd) };
  } catch (err) {
    return { items: [], error: err.message };
  }
});

ipcMain.handle('artifacts:assign', (_e, key, patch) => {
  const office = patch?.office;
  const agentId = patch?.agentId;
  if (agentId && !agents.some((a) => a.id === agentId)) return { error: 'agent not found' };
  return { item: artifactsHub().assign(key, { office, agentId }) };
});

ipcMain.on('artifacts:revealFile', (_e, key) => {
  const item = artifactsHub().get(key);
  if (item?.kind === 'local' && fs.existsSync(item.file)) shell.showItemInFolder(item.file);
});

ipcMain.on('page:reveal', (_e, url) => {
  try {
    const file = pages.fromUrl(url);
    if (file && /\.html?$/i.test(file)) shell.openPath(file);
  } catch {}
});

function setCurrentTask(caller, { agent_id, text, url }) {
  const id = String(agent_id || '').trim();
  const target = !id || id === caller.id ? caller : visibleTo(caller).find((a) => a.id === id);
  if (!target) throw new Error(`No agent with id "${id}" is visible to you. Use list_agents to get the ids.`);
  const rawUrl = String(url || '').trim();
  if (rawUrl && !normalizeUrl(rawUrl)) throw new Error(`"${rawUrl}" is not a valid link. Use an http(s) URL.`);
  const task = setAgentTask(target, { text, url });
  send('agent:task', target.id, task);
  const who = target === caller ? 'your' : `${target.name}'s`;
  if (!task) return `Cleared ${who} current task.`;
  return `Set ${who} current task to "${task.text}"${task.url ? ` (${task.url})` : ''}.`;
}

// ---------- Notas pelo MCP ----------

const NOTES_MAX = 100000;
const cleanNotes = (text) => String(text || '').replace(/\r\n/g, '\n').slice(0, NOTES_MAX).trimEnd();

function notesSchema(edit) {
  return {
    type: 'object',
    properties: {
      note_id: {
        type: 'string',
        description: edit ? 'The note to change, from read_notes. Leave it out to create a new note.' : 'Read only this note.',
      },
      folder: {
        type: 'string',
        description: 'The exact office folder (the "folder" field of list_agents). Leave it out for your own office.',
      },
      ...(edit
        ? {
            text: { type: 'string', description: 'The text, in Markdown. The first line works as the title.' },
            mode: { type: 'string', enum: ['replace', 'append'], description: 'Only with note_id. Default "replace".' },
          }
        : {}),
    },
    required: edit ? ['text'] : [],
    additionalProperties: false,
  };
}

const knownProjects = () => new Set([...Object.keys(offices), ...Object.keys(projectNotes), ...agents.map((a) => a.cwd)]);

function newNote(author, text) {
  const now = new Date().toISOString();
  return { id: crypto.randomUUID().slice(0, 8), author: author.author, authorName: author.authorName, text, createdAt: now, updatedAt: now };
}

const officeNotes = (cwd) => projectNotes[cwd] || [];

// Grava a lista do escritório e avisa a tela (e o celular).
function notesChanged(cwd) {
  if (!projectNotes[cwd]?.length) delete projectNotes[cwd];
  saveAgents();
  send('notes:changed', { cwd }, officeNotes(cwd));
}

function noteAuthorName(note) {
  if (note.author === 'me') return me.name || 'the user';
  return findAgent(note.author)?.name || note.authorName || 'someone';
}

// O que um agente pode fazer com o nível de acesso atual, em palavras para ele.
function notesRules() {
  return {
    self: 'You can read and edit only the notes you wrote, in your own office.',
    project: 'You can read and edit all notes of your own office.',
    all: 'You can read and edit the notes of any office.',
  }[settings.notesAccess];
}

function notesDenied(what) {
  return new Error(`You are not allowed to access ${what}. ${notesRules()} The user can change this in Settings > Agents. Tell the user.`);
}

// Resolve o escritório e confere a permissão de chegar nele.
function notesOffice(caller, folder) {
  const cwd = folder === undefined || folder === '' ? caller.cwd : expandHome(String(folder).trim()).replace(/\/+$/, '') || '/';
  if (!knownProjects().has(cwd)) throw new Error(`No office with folder "${folder}". Use the exact "folder" of an agent from list_agents.`);
  if (cwd !== caller.cwd && settings.notesAccess !== 'all') throw notesDenied(`the notes of the ${officeName(cwd)} office`);
  return cwd;
}

const canTouchNote = (caller, note) => settings.notesAccess !== 'self' || note.author === caller.id;

function findNote(cwd, id) {
  const note = officeNotes(cwd).find((n) => n.id === String(id || '').trim());
  if (!note) throw new Error(`No note with id "${id}" in the ${officeName(cwd)} office. Use read_notes to get the ids.`);
  return note;
}

function noteBlock(note) {
  return `--- note ${note.id} by ${noteAuthorName(note)}${note.author === 'me' ? ' (the user)' : ''}, updated ${note.updatedAt.slice(0, 16).replace('T', ' ')} ---\n${note.text}`;
}

function readNotes(caller, { note_id, folder } = {}) {
  const cwd = notesOffice(caller, folder);
  if (note_id) {
    const note = findNote(cwd, note_id);
    if (!canTouchNote(caller, note)) throw notesDenied(`the notes of ${noteAuthorName(note)}`);
    return `${noteBlock(note)}\n\n(${notesRules()})`;
  }
  const list = officeNotes(cwd).filter((n) => canTouchNote(caller, n));
  if (!list.length) return `The ${officeName(cwd)} office has no notes you can read yet.\n\n(${notesRules()})`;
  // Muitas notas grandes: o texto inteiro vai até um limite, o resto só com a primeira linha.
  let room = 60000;
  const parts = list.map((n) => {
    if (n.text.length <= room) {
      room -= n.text.length;
      return noteBlock(n);
    }
    return `--- note ${n.id} by ${noteAuthorName(n)} (too long to show here, pass note_id to read it) ---\n${n.text.split('\n')[0].slice(0, 200)}`;
  });
  return `Notes of the ${officeName(cwd)} office (${list.length}):\n\n${parts.join('\n\n')}\n\n(${notesRules()})`;
}

function editNotes(caller, { text, mode = 'replace', note_id, folder }) {
  if (typeof text !== 'string') throw new Error('Pass the text.');
  if (mode !== 'replace' && mode !== 'append') throw new Error('mode must be "replace" or "append".');
  const cwd = notesOffice(caller, folder);
  if (!note_id) {
    const clean = cleanNotes(text);
    if (!clean.trim()) throw new Error('The new note is empty. Pass some text.');
    const note = newNote({ author: caller.id, authorName: caller.name }, clean);
    (projectNotes[cwd] ||= []).unshift(note);
    notesChanged(cwd);
    return `Created note ${note.id} in the ${officeName(cwd)} office (${clean.length} characters).`;
  }
  const note = findNote(cwd, note_id);
  if (!canTouchNote(caller, note)) throw notesDenied(`the notes of ${noteAuthorName(note)}`);
  const next = cleanNotes(mode === 'append' ? [note.text.trimEnd(), text.trim()].filter(Boolean).join('\n\n') : text);
  if (!next.trim()) {
    projectNotes[cwd] = officeNotes(cwd).filter((n) => n !== note);
    notesChanged(cwd);
    return `Deleted note ${note.id}.`;
  }
  note.text = next;
  note.updatedAt = new Date().toISOString();
  notesChanged(cwd);
  return `Saved note ${note.id} (${next.length} characters).`;
}

// Colunas do quadro de uma pasta, na ordem da tela.
function boardColumns(cwd) {
  return [
    { id: 'todo', name: 'To do' },
    { id: 'me', name: me.name || 'User' },
    ...agents.filter((a) => a.cwd === cwd).map((a) => ({ id: a.id, name: a.name })),
    { id: 'done', name: 'Done' },
  ];
}

function boardCard(cwd, id) {
  const card = (boards[cwd] || []).find((c) => c.id === String(id || ''));
  if (!card) throw new Error(`No card with id "${id}" on the ${officeName(cwd)} board. Use list_tasks to see the cards.`);
  return card;
}

function listTaskCards(caller) {
  const cwd = caller.cwd;
  const columns = boardColumns(cwd);
  const known = new Set(columns.map((c) => c.id));
  return {
    office: officeName(cwd),
    columns,
    cards: (boards[cwd] || []).map((card) => {
      const column = known.has(card.column) ? card.column : 'todo'; // agente saiu: o quadro mostra em To do
      return {
        id: card.id,
        title: card.title,
        column: { id: column, name: columns.find((c) => c.id === column).name },
        details: card.hasDetails ? store.readDetails(card.id) : '',
        createdAt: card.createdAt || null,
        startedAt: card.startedAt || null,
        ...(card.run ? { status: card.run.state } : {}),
        ...(card.from ? { from: card.from } : {}),
        ...(card.trigger ? { trigger: card.trigger.type } : {}),
        ...(card.recurrence ? { recurrence: card.recurrence } : {}),
        ...(card.jira ? { jira: { key: card.jira.key, url: card.jira.url, status: card.jira.status?.name || '', readOnly: true } } : {}),
      };
    }),
  };
}

function updateTaskCard(caller, id, { title: rawTitle, details: rawDetails }) {
  const cwd = caller.cwd;
  const card = boardCard(cwd, id);
  if (card.jira) throw new Error(`"${card.title}" comes from Jira (${card.jira.key}) and is read-only here: edit it in Jira (${card.jira.url}). You can only move it, with move_task.`);
  if (rawTitle === undefined && rawDetails === undefined) throw new Error('Pass a title, details or both.');
  const title = rawTitle === undefined ? card.title : cleanCardTitle(rawTitle);
  if (!title) throw new Error('The title is empty.');
  if (rawDetails !== undefined) {
    const details = cleanCardDetails(rawDetails);
    store.writeDetails(card.id, details); // antes do quadro, como no boards:save
    if (details) card.hasDetails = true;
    else delete card.hasDetails;
  }
  card.title = title;
  saveBoard(cwd, boards[cwd]);
  pushBoard(cwd);
  return `Updated card ${card.id} ("${title}").`;
}

function moveTaskCard(caller, id, column) {
  const cwd = caller.cwd;
  const card = boardCard(cwd, id);
  const target = boardColumns(cwd).find((c) => c.id === column);
  if (!target) throw new Error(`Unknown column "${column}". Use "todo", "done", "me" or an agent id from list_tasks.`);
  if (startingCards.has(card.id)) throw new Error('This card is being delivered to an agent right now. Try again in a moment.');
  moveCard(cwd, card.id, column);
  pushBoard(cwd);
  const synced = card.jira && !card.jira.gone ? ` The Jira issue ${card.jira.key} follows; if Jira refuses the move, the card goes back.` : '';
  return `Moved "${card.title}" to ${target.name}.${synced}`;
}

function deleteTaskCard(caller, id) {
  const cwd = caller.cwd;
  const card = boardCard(cwd, id);
  if (startingCards.has(card.id)) throw new Error('This card is being delivered to an agent right now. Try again in a moment.');
  if (!jiraDeletable(card)) throw new Error(`"${card.title}" comes from Jira (${card.jira.key}) and can't be deleted here. It leaves the board on its own when the issue leaves the office's Jira filter. You can move it with move_task.`);
  deleteCard(cwd, card.id);
  pushBoard(cwd);
  return `Deleted "${card.title}".`;
}

// Card novo no To-do do quadro da pasta de quem chamou. O texto vai antes do quadro,
// como no boards:save: se cair no meio, sobra um arquivo sem uso, nunca um card sem texto.
function addTaskCard(me, rawTitle, rawDetails) {
  const title = cleanCardTitle(rawTitle);
  if (!title) throw new Error('The title is empty.');
  const cwd = me.cwd;
  const id = crypto.randomUUID();
  const details = cleanCardDetails(rawDetails);
  const card = { id, title, column: 'todo', createdAt: new Date().toISOString() };
  if (details) {
    store.writeDetails(id, details);
    card.hasDetails = true;
  }
  saveBoard(cwd, [...(boards[cwd] || []), card]);
  pushBoard(cwd); // o quadro pode estar aberto
  return `Added "${title}" to the To do column of the ${officeName(cwd)} board. Card id: ${id}`;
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
    titleBarOverlay: { color: '#141517', symbolColor: '#d8dae0', height: 39 },
    autoHideMenuBar: true,
  };
}

function createWindow() {
  win = new BrowserWindow({
    width: 1300,
    height: 820,
    minWidth: 700,
    minHeight: 400,
    backgroundColor: '#1a1b1e',
    ...windowChrome(),
    icon: APP_ICON,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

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

  // Recarregar a janela (⌘R) recria a interface: encerra os processos
  // para não deixar sessões do Claude rodando escondidas. Só o frame principal:
  // o iframe do painel de páginas também carrega e não pode derrubar os agentes.
  win.webContents.on('did-start-navigation', (e) => {
    if (e.isMainFrame && !e.isSameDocument) killAll();
  });

  // Voltou para a janela: o agente aberto já foi visto.
  win.on('focus', () => {
    if (viewingId) markSeen(viewingId);
    checkFolders();
  });

  win.on('closed', () => {
    win = null;
    closeRemoteWindow(); // senão a janela invisível segura o app aberto
  });
}

function send(channel, ...args) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, ...args);
  remoteNotify(channel, args);
}

// ---------- IPC ----------

ipcMain.handle('settings:get', () => publicSettings());

ipcMain.handle('settings:set', (_e, patch) => {
  const before = settings.language;
  settings = cleanSettings(patch || {}, settings);
  saveSettings();
  updateBadge();
  updateKeepAwake();
  if (settings.language !== before) changeLanguage();
  applyRemote();
  return publicSettings();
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
ipcMain.handle('me:update', (_e, { name, appearance }) => {
  me = { name: String(name || '').trim().slice(0, 40), appearance };
  saveAgents();
  return me;
});

function changeLanguage() {
  i18n.setLanguage(settings.language);
  send('i18n:changed', i18n.bundle());
}

// Volta tudo para o config.json do projeto.
ipcMain.handle('settings:reset', () => {
  const before = settings.language;
  settings = baseSettings();
  if (settings.language !== before) changeLanguage();
  try {
    fs.rmSync(settingsFile, { force: true });
  } catch {}
  updateBadge();
  applyRemote();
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

ipcMain.handle('dialog:pickFolder', async (_e, defaultPath, title) => {
  const result = await dialog.showOpenDialog(win, {
    title: title || t('dialog.pickFolder'),
    defaultPath,
    properties: ['openDirectory', 'createDirectory'],
  });
  return result.canceled ? null : result.filePaths[0];
});

ipcMain.handle('agents:list', () => agents.map(publicAgent));

ipcMain.handle('offices:list', () => ({ offices, order: officeOrder, notes: projectNotes, pending: pendingOffices() }));

// Atualiza só os campos enviados (nome, descrição, recolhido).
ipcMain.handle('offices:update', (_e, cwd, patch) => {
  const office = { name: path.basename(cwd), description: '', ...offices[cwd] };
  if (patch.name !== undefined) office.name = patch.name.trim() || path.basename(cwd);
  if (patch.description !== undefined) office.description = patch.description.trim();
  if (patch.collapsed !== undefined) office.collapsed = !!patch.collapsed;
  const here = agents.filter((a) => a.cwd === cwd);
  const blocked = (a) => [mcpAccess.deniedFor(office.mcpAccess, a.id).join(), toolRules.rulesFor(office, a).join()].join('|');
  const before = new Map(here.map((a) => [a.id, blocked(a)]));
  const skillSig = (a) => skills.signature(skills.effective(office, a));
  const beforeSkills = new Map(here.map((a) => [a.id, skillSig(a)]));
  if (patch.mcpAccess !== undefined) office.mcpAccess = mcpAccess.cleanAccess(patch.mcpAccess, here.map((a) => a.id));
  if (patch.toolRules !== undefined) {
    const rules = toolRules.cleanRules(patch.toolRules);
    if (rules.length) office.toolRules = rules;
    else delete office.toolRules;
  }
  // Coordenador: quem entra ou sai do papel muda de persona e de ferramentas (reinicia).
  const coordBefore = coordinator.cleanConfig(office.coordinator)?.agentId || null;
  if (patch.coordinator !== undefined) {
    const config = coordinator.cleanConfig(patch.coordinator, here.map((a) => a.id));
    if (config) office.coordinator = config;
    else delete office.coordinator;
  }
  const coordAfter = coordinator.cleanConfig(office.coordinator)?.agentId || null;
  const coordChanged = new Set(coordBefore !== coordAfter ? [coordBefore, coordAfter].filter(Boolean) : []);
  if (patch.skills !== undefined) {
    const config = skills.cleanConfig(patch.skills);
    if (config) office.skills = config;
    else delete office.skills;
  }
  // Regras importadas do .claude/settings.json da pasta: saem de lá (agora valem só pelo escritório).
  const { changed: projectChanged, error: projectError } = dropFromProject(cwd, patch.removeFromProject);
  // Quem está trabalhando só pega a mudança ao reiniciar.
  const affected = here
    .filter(
      (a) =>
        running.has(a.id) &&
        ((providerOf(a) === 'claude' && (projectChanged || before.get(a.id) !== blocked(a))) ||
          (providerOf(a) !== 'custom' && (beforeSkills.get(a.id) !== skillSig(a) || coordChanged.has(a.id)))),
    )
    .map((a) => a.id);
  if (patch.setupScript !== undefined) office.setupScript = String(patch.setupScript).trim().slice(0, 4000);
  if (patch.runScript !== undefined) office.runScript = String(patch.runScript).trim().slice(0, 1000);
  if (patch.autoQueue !== undefined) {
    if (patch.autoQueue) office.autoQueue = true;
    else delete office.autoQueue;
  }
  if (patch.jira !== undefined) {
    const cfg = jira.cleanOfficeJira(patch.jira);
    if (JSON.stringify(cfg) !== JSON.stringify(office.jira || null)) setTimeout(pollJira, 500);
    if (cfg) office.jira = cfg;
    else delete office.jira;
  }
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
  offices[cwd] = office;
  saveAgents();
  if (patch.skills !== undefined) syncCodexSkills();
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

// ---------- Biblioteca de skills ----------

ipcMain.handle('skills:library', () => skills.listLibrary(skillLibraryDir()));

// Plugins e skills que as sessões desta pasta já recebem do Claude Code e do Codex.
ipcMain.handle('skills:installed', (_e, cwd) =>
  skills.listInstalled({
    cwd: typeof cwd === 'string' && cwd ? cwd : null,
    claudeDirs: [...claudeConfigDirs()].filter((d) => !d.endsWith('.json')),
    codexHomes: [...codexHomes()],
    home: os.homedir(),
  }),
);

// Troca o nome da skill nas escolhas dos escritórios e dos agentes (null = tira).
function renameSkillEverywhere(from, to) {
  const fix = (holder) => {
    const config = skills.cleanConfig(holder.skills);
    if (!config || !config.library.includes(from)) return;
    config.library = [...new Set(config.library.map((n) => (n === from ? to : n)).filter(Boolean))];
    const clean = skills.cleanConfig(config);
    if (clean) holder.skills = clean;
    else delete holder.skills;
  };
  Object.values(offices).forEach(fix);
  agents.forEach(fix);
  saveAgents();
}

ipcMain.handle('skills:save', (_e, skill) => {
  const result = skills.saveSkill(skillLibraryDir(), skill || {});
  if (result.skill && skill.previous && skill.previous !== result.skill.name) renameSkillEverywhere(skill.previous, result.skill.name);
  if (result.skill) syncCodexSkills();
  return result;
});

ipcMain.handle('skills:delete', (_e, name) => {
  const removed = skills.deleteSkill(skillLibraryDir(), String(name));
  if (removed) {
    renameSkillEverywhere(String(name), null);
    syncCodexSkills();
  }
  return removed;
});

// A pasta do escritório foi renomeada ou movida: passa os agentes, os dados do escritório
// e o histórico do Claude Code para o caminho novo.
ipcMain.handle('offices:relink', (_e, from, to) => {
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
  if (boards[from]) {
    boards[to] = [...(boards[to] || []), ...boards[from]];
    delete boards[from];
  }
  if (projectNotes[from]) {
    projectNotes[to] = [...(projectNotes[to] || []), ...projectNotes[from]];
    delete projectNotes[from];
  }

  saveAgents();
  checkFolders();
  return { agents: moved.map(publicAgent), offices, order: officeOrder, notes: projectNotes, pending: pendingOffices() };
});

ipcMain.handle('offices:reorder', (_e, cwds) => {
  officeOrder = cwds.filter((c) => typeof c === 'string');
  saveAgents();
});

// Reordena os agentes conforme a lista de ids; quem não estiver nela mantém a posição relativa no fim.
ipcMain.handle('agents:reorder', (_e, ids) => {
  const pos = new Map(ids.map((id, i) => [id, i]));
  agents = agents
    .map((a, i) => ({ a, i }))
    .sort((x, y) => (pos.get(x.a.id) ?? ids.length + x.i) - (pos.get(y.a.id) ?? ids.length + y.i))
    .map(({ a }) => a);
  saveAgents();
});

ipcMain.handle('agents:codexModels', () => providers.codexModels(codexHomes()));

ipcMain.handle('agents:create', (_e, def) => createAgent(def));

async function createAgent({ name, cwd, profession, instructions, appearance, provider, model, effort, isolated, command, toolRules: rules, skills: skillConfig, removeFromProject }) {
  const chosen = pick(provider, PROVIDERS) || 'claude';
  const agent = {
    id: crypto.randomUUID(),
    sessionId: null, // criado quando o agente inicia
    name: name.trim() || path.basename(cwd),
    cwd,
    profession: (profession || '').trim(),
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
  const ownSkills = skills.cleanConfig(skillConfig);
  if (ownSkills) agent.skills = ownSkills;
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
ipcMain.handle('agents:update', (_e, id, patch) => updateAgent(id, patch));

async function updateAgent(id, patch) {
  const agent = findAgent(id);
  if (!agent) return null;
  const name = patch.name !== undefined ? patch.name.trim() || agent.name : agent.name;
  const instructions = patch.instructions ?? agent.instructions;
  const profession = patch.profession !== undefined ? patch.profession.trim() : agent.profession || '';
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
  const ownSkills = patch.skills !== undefined ? skills.cleanConfig(patch.skills) : skills.cleanConfig(agent.skills);
  const skillsChanged = JSON.stringify(ownSkills) !== JSON.stringify(skills.cleanConfig(agent.skills));
  const project = dropFromProject(agent.cwd, patch.removeFromProject);
  const needsRestart =
    running.has(id) &&
    (switching ||
      moved ||
      (agent.command || '') !== command ||
      (agent.toolRules || []).join('\n') !== ownRules.join('\n') ||
      skillsChanged ||
      project.changed ||
      agent.name !== name ||
      agent.instructions !== instructions ||
      (agent.profession || '') !== profession ||
      (agent.model || '') !== model ||
      (agent.effort || '') !== effort);
  providers.switchProvider(agent, provider);
  agent.name = name;
  agent.model = model;
  agent.effort = effort;
  agent.profession = profession;
  agent.instructions = instructions;
  agent.command = command;
  if (ownRules.length) agent.toolRules = ownRules;
  else delete agent.toolRules;
  if (ownSkills) agent.skills = ownSkills;
  else delete agent.skills;
  if (patch.appearance) agent.appearance = patch.appearance;
  saveAgents();
  if (skillsChanged || switching) syncCodexSkills();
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

// PRs abertos em seu nome no repositório do escritório do agente (barra da direita).
ipcMain.handle('prs:list', async (_e, id, force) => {
  const agent = findAgent(id);
  if (!agent?.cwd) return { error: 'notFound', prs: [] };
  return prs.list(agent.cwd, await toolEnv(), { force: !!force });
});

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

let memoryWatch = { cwd: null, watchers: [], timer: null };

function stopMemoryWatch() {
  clearTimeout(memoryWatch.timer);
  for (const w of memoryWatch.watchers) w.close();
  memoryWatch = { cwd: null, watchers: [], timer: null };
}

// Vigia a pasta de memória de cada perfil; se ela ainda não existe, a do projeto,
// para perceber quando for criada. Avisa a tela uma vez por rajada de mudanças.
function watchMemory(cwd) {
  stopMemoryWatch();
  if (!cwd) return;
  memoryWatch.cwd = cwd;
  const changed = () => {
    clearTimeout(memoryWatch.timer);
    memoryWatch.timer = setTimeout(() => send('memory:changed', cwd), 300);
  };
  for (const configDir of claudeProfileDirs()) {
    const dir = memory.memoryDir(configDir, cwd);
    for (const target of [dir, path.dirname(dir)]) {
      try {
        const w = fs.watch(target, changed);
        w.on('error', () => w.close());
        memoryWatch.watchers.push(w);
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

ipcMain.handle('memory:watch', (_e, cwd) => watchMemory(cwd ? String(cwd) : null));

// ---------- Notas (texto livre, por projeto e por agente) ----------

// A tela cria, edita e apaga notas. Quem cria pela tela é você ('me').
ipcMain.handle('notes:create', (_e, cwd, text) => {
  cwd = String(cwd || '');
  if (!cwd) return null;
  const note = newNote({ author: 'me', authorName: me.name }, cleanNotes(text));
  (projectNotes[cwd] ||= []).unshift(note);
  saveAgents();
  remoteNotify('notes:changed', [{ cwd }]);
  return note;
});

ipcMain.handle('notes:update', (_e, cwd, id, text) => {
  const note = officeNotes(cwd).find((n) => n.id === id);
  if (!note) return null;
  note.text = cleanNotes(text);
  note.updatedAt = new Date().toISOString();
  saveAgents();
  remoteNotify('notes:changed', [{ cwd }]);
  return note;
});

// Troca quem é o responsável pela nota: você ('me') ou um agente que existe.
ipcMain.handle('notes:setAuthor', (_e, cwd, id, author) => {
  const note = officeNotes(cwd).find((n) => n.id === id);
  if (!note) return null;
  author = String(author || '');
  if (author === 'me') note.authorName = me.name;
  else {
    const agent = findAgent(author);
    if (!agent) return null;
    note.authorName = agent.name;
  }
  note.author = author;
  saveAgents();
  remoteNotify('notes:changed', [{ cwd }]);
  return note;
});

ipcMain.handle('notes:delete', (_e, cwd, id) => {
  if (!projectNotes[cwd]) return;
  projectNotes[cwd] = projectNotes[cwd].filter((n) => n.id !== id);
  if (!projectNotes[cwd].length) delete projectNotes[cwd];
  saveAgents();
  remoteNotify('notes:changed', [{ cwd }]);
});

// ---------- Quadro de tarefas (um por pasta) ----------

const CARD_TITLE_MAX = 300;
const cleanCardTitle = (title) => String(title || '').trim().slice(0, CARD_TITLE_MAX);
const CARD_DETAILS_MAX = 100000;
const cleanCardDetails = (text) => String(text || '').replace(/\r\n/g, '\n').slice(0, CARD_DETAILS_MAX).trimEnd();

// Pastas com tarefa ainda não concluída. Elas continuam na lista mesmo sem agentes.
function pendingOffices() {
  return Object.keys(boards).filter((cwd) => boards[cwd].some((card) => card.column !== 'done'));
}

function saveBoard(cwd, cards) {
  // Quando o card foi concluído: o painel do escritório usa no resumo do dia e no ranking.
  for (const card of cards) {
    if (card.column === 'done') card.doneAt ||= new Date().toISOString();
    else delete card.doneAt;
  }
  if (cards.length) boards[cwd] = cards;
  else delete boards[cwd];
  saveAgents();
  send('boards:pending', pendingOffices());
  send('boards:changed', cwd, cards);
  return cards;
}

ipcMain.handle('boards:list', (_e, cwd) => boards[cwd] || []);

ipcMain.handle('boards:add', (_e, cwd, rawTitle) => {
  const cards = boards[cwd] || [];
  const title = cleanCardTitle(rawTitle);
  if (!title) return cards;
  return saveBoard(cwd, [...cards, { id: crypto.randomUUID(), title, column: 'todo', createdAt: new Date().toISOString() }]);
});

ipcMain.handle('boards:rename', (_e, cwd, id, rawTitle) => {
  const cards = boards[cwd] || [];
  const card = cards.find((c) => c.id === id);
  const title = cleanCardTitle(rawTitle);
  if (!card || !title || card.jira) return cards; // card do Jira: o título vem de lá
  card.title = title;
  return saveBoard(cwd, cards);
});

ipcMain.handle('boards:details', (_e, cwd, id) => {
  const card = (boards[cwd] || []).find((c) => c.id === id);
  return card?.hasDetails ? store.readDetails(id) : '';
});

// O texto vai antes do quadro: se cair no meio, sobra um arquivo sem uso, nunca um card sem texto.
ipcMain.handle('boards:save', (_e, cwd, id, { title: rawTitle, details: rawDetails, recurrence: rawRecurrence, trigger: rawTrigger, handoff: rawHandoff }) => {
  const cards = boards[cwd] || [];
  const card = cards.find((c) => c.id === id);
  const title = cleanCardTitle(rawTitle);
  if (!card || !title || card.jira) return cards; // card do Jira: só dá para mover
  const details = cleanCardDetails(rawDetails);
  store.writeDetails(id, details);
  card.title = title;
  if (details) card.hasDetails = true;
  else delete card.hasDetails;
  const schedule = recurrence.cleanRecurrence(rawRecurrence, card.recurrence, Date.now());
  if (schedule) {
    card.recurrence = schedule;
    delete card.startedAt; // recorrente pode rodar de novo; o que vale é a última execução
  } else {
    delete card.recurrence;
  }
  const trigger = triggers.cleanTrigger(rawTrigger, card.trigger);
  if (trigger) {
    card.trigger = trigger;
    delete card.startedAt; // pode rodar de novo a cada evento
    setTimeout(pollTriggers, 1000); // a primeira consulta registra o que já existe
  } else {
    delete card.trigger;
  }
  const handoff = cleanHandoff(cwd, rawHandoff);
  if (handoff.length) card.handoff = handoff;
  else delete card.handoff;
  updateKeepAwake();
  return saveBoard(cwd, cards);
});

// Passagem de bastão: para quem o card vai quando quem está com ele terminar.
// Agentes do mesmo escritório ou 'me' (você), no máximo 4 etapas, 'me' encerra a lista.
const HANDOFF_STEPS = 4;
function cleanHandoff(cwd, raw) {
  if (!Array.isArray(raw)) return [];
  const steps = [];
  for (const step of raw.slice(0, HANDOFF_STEPS)) {
    const ok = step === 'me' || agents.some((a) => a.id === step && a.cwd === cwd);
    if (!ok || steps[steps.length - 1] === step) continue;
    steps.push(step);
    if (step === 'me') break;
  }
  return steps;
}

// Põe o card na coluna, antes de beforeId (sem beforeId, no fim da coluna).
ipcMain.handle('boards:move', (_e, cwd, id, column, beforeId) => moveCard(cwd, id, column, beforeId));

function moveCard(cwd, id, column, beforeId) {
  const cards = boards[cwd] || [];
  const card = cards.find((c) => c.id === id);
  const validColumn = column === 'todo' || column === 'done' || column === 'me' || agents.some((a) => a.id === column && a.cwd === cwd);
  if (!card || !validColumn) return cards;
  const from = card.column;
  if (card.column !== column) {
    // Quem terminou fica guardado, para as tarefas do funcionário mostrarem as concluídas dele.
    if (column === 'done' && card.column !== 'todo') card.doneBy = card.column;
    else if (column !== 'done') delete card.doneBy;
    delete card.startedAt; // na coluna nova, ainda não foi iniciada
    delete card.handoffNote; // a entrega pendente era para quem estava antes
    if (card.column !== 'done') delete card.run;
    if (card.recurrence) card.recurrence = recurrence.resumed(card.recurrence, Date.now());
  }
  card.column = column;
  const rest = cards.filter((c) => c !== card);
  const at = rest.findIndex((c) => c.id === beforeId);
  rest.splice(at < 0 ? rest.length : at, 0, card);
  const saved = saveBoard(cwd, rest);
  updateKeepAwake();
  if (card.jira && from !== column) pushJiraMove(cwd, card, from);
  return saved;
}

// O título e os detalhes do card chegam ao agente como um pedido seu.
const startingCards = new Set();
const deliveringTo = new Set(); // agentes recebendo um card agora

const columnAgent = (cwd, card) => agents.find((a) => a.id === card.column && a.cwd === cwd);

async function deliverCard(card, target, extra = '') {
  startingCards.add(card.id);
  deliveringTo.add(target.id);
  try {
    const details = card.hasDetails ? store.readDetails(card.id) : '';
    const message = cleanTask([card.title, details, extra].filter(Boolean).join('\n\n'));
    const cwd = target.cwd;
    const run = runs.add(target.id, { message, cardId: card.id, cwd });
    const { error } = await deliverToAgent(target, message);
    if (error) {
      runs.remove(target.id, run);
      return error;
    }
    // O hook do pedido ainda vai chegar; até lá outro card não pode entrar.
    openTurns.set(target.id, Date.now());
    setCardRun(cwd, card.id, 'queued');
    return null;
  } finally {
    startingCards.delete(card.id);
    deliveringTo.delete(target.id);
  }
}

ipcMain.handle('boards:start', (_e, cwd, id) => startBoardCard(cwd, id));

// Entrega o card ao agente da coluna dele (Iniciar tarefa, na janela ou no celular).
async function startBoardCard(cwd, id) {
  const card = (boards[cwd] || []).find((c) => c.id === id);
  const target = card && columnAgent(cwd, card);
  if (!target || (card.startedAt && !card.recurrence) || startingCards.has(id)) return { cards: boards[cwd] || [] };
  const error = await deliverCard(card, target);
  if (!error) {
    // "Executar agora" numa recorrente não mexe na agenda.
    if (card.recurrence) {
      card.recurrence = { ...card.recurrence, lastRunAt: new Date().toISOString() };
      delete card.recurrence.lastError;
      delete card.recurrence.retryAt;
    } else {
      card.startedAt = new Date().toISOString();
    }
    saveAgents();
  }
  return { cards: boards[cwd] || [], error };
}

// ---------- Tarefas recorrentes: o app entrega o card ao agente da coluna a cada x tempo ----------
// Só roda com o app aberto e com o card na coluna de um agente. O que venceu com o app fechado
// ou com o Mac dormindo roda uma vez, não uma para cada horário perdido.

const RECURRING_TICK_MS = 15000;
// O Stop não chega quando você interrompe o agente (Esc). Sem nenhum hook por este tempo,
// o pedido é dado como encerrado para a tarefa não ficar presa para sempre.
const TURN_STALE_MS = 10 * 60 * 1000;
const DRAFT_HOLD_MS = 5 * 60 * 1000;

// Enter e Ctrl+C encerram o que você estava digitando. Setas e outras sequências não são texto,
// mas a colagem e o Shift+Enter (\x1b\r, uma linha nova no rascunho) são.
function noteTyping(id, data) {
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

function pushBoard(cwd) {
  send('boards:updated', cwd, boards[cwd] || [], [...startingCards]);
}

async function runRecurringCard(cwd, card, target) {
  const delivery = deliverCard(card, target);
  pushBoard(cwd);
  let error;
  try {
    error = await delivery;
  } catch (err) {
    console.error('mini-office: recurring task failed', err);
    error = 'failed';
  }
  const rec = card.recurrence;
  // 'waiting': você precisa responder o agente; continua vencida e tenta de novo quando ele liberar.
  if (rec && error !== 'waiting') {
    const now = Date.now();
    card.recurrence = error ? recurrence.afterFailure(rec, now, error) : recurrence.afterSuccess(rec, now);
    // Avisa só quando o problema aparece, não a cada nova tentativa.
    if (error && rec.lastError !== error && settings.notifications) {
      notify(target.id, target.name, t(`board.startError.${error}`, { name: target.name }));
    }
    saveAgents();
  }
  pushBoard(cwd);
}

function runDueCards() {
  const now = Date.now();
  for (const [cwd, cards] of Object.entries(boards)) {
    for (const card of cards) {
      if (card.handoffNote && !startingCards.has(card.id)) {
        const target = columnAgent(cwd, card);
        if (target && !leaving.has(target.id) && freeForRecurring(target.id)) runHandoffCard(cwd, card, target);
        continue;
      }
      if (card.trigger?.pending?.length && !startingCards.has(card.id)) {
        const target = columnAgent(cwd, card);
        if (target && freeForRecurring(target.id)) runTriggeredCard(cwd, card, target);
        continue;
      }
      if (!card.recurrence || startingCards.has(card.id) || !recurrence.isDue(card.recurrence, now)) continue;
      const target = columnAgent(cwd, card);
      if (target && freeForRecurring(target.id)) runRecurringCard(cwd, card, target);
    }
  }
  runQueues();
}

// ---------- Fila automática ----------
// No escritório com a fila ligada, quem está no escritório e livre pega sozinho o próximo
// card da coluna dele (de cima para baixo). Recorrentes e com gatilho têm agenda própria.
const BUSY_RUN = new Set(['queued', 'running', 'waiting']);

function nextQueued(cwd, agent) {
  const cards = boards[cwd] || [];
  const mine = cards.filter((c) => c.column === agent.id);
  if (mine.some((c) => startingCards.has(c.id) || c.handoffNote || BUSY_RUN.has(c.run?.state))) return null;
  return mine.find((c) => !c.startedAt && !c.recurrence && !c.trigger) || null;
}

function runQueues() {
  for (const [cwd, office] of Object.entries(offices)) {
    if (!office.autoQueue) continue;
    for (const agent of agents) {
      if (agent.cwd !== cwd || !running.has(agent.id) || !readyAgents.has(agent.id)) continue;
      if (leaving.has(agent.id) || !freeForRecurring(agent.id)) continue;
      const card = nextQueued(cwd, agent);
      if (!card) continue;
      const started = startBoardCard(cwd, card.id);
      pushBoard(cwd);
      started.then(() => pushBoard(cwd)).catch((err) => console.warn('[fila] falhou', err.message));
    }
  }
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
        if (!running.has(a.id)) send('agent:autostart', a.id);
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

// ---------- Gatilhos do GitHub ----------

const TRIGGER_POLL_MS = 5 * 60 * 1000;
let pollingTriggers = false;

// Uma consulta por pasta e tipo, para todos os cards com gatilho na coluna de um agente.
async function pollTriggers() {
  if (pollingTriggers) return;
  pollingTriggers = true;
  try {
    const env = await toolEnv();
    const results = new Map(); // "cwd\0type" -> resposta do gh
    for (const [cwd, cards] of Object.entries(boards)) {
      for (const card of cards) {
        if (!card.trigger || !columnAgent(cwd, card)) continue;
        const key = `${cwd}\0${card.trigger.type}`;
        if (!results.has(key)) results.set(key, await triggers.query(card.trigger.type, cwd, env));
        const result = results.get(key);
        if (result.error) {
          card.trigger.lastError = result.error;
          continue;
        }
        delete card.trigger.lastError;
        const { fresh, seen } = triggers.diff(card.trigger, triggers.events(card.trigger.type, result.items));
        card.trigger.seen = seen;
        card.trigger.checkedAt = new Date().toISOString();
        if (fresh.length) card.trigger.pending = [...(card.trigger.pending || []), ...fresh].slice(-20);
      }
      pushBoard(cwd);
    }
    saveAgents();
    runDueCards();
  } catch (err) {
    console.warn('[gatilhos] falhou', err.message);
  } finally {
    pollingTriggers = false;
  }
}

async function runTriggeredCard(cwd, card, target) {
  const event = card.trigger.pending[0];
  const delivery = deliverCard(card, target, triggers.describe(card.trigger.type, event));
  pushBoard(cwd);
  const error = await delivery.catch(() => 'failed');
  if (!error) {
    card.trigger.pending = card.trigger.pending.slice(1);
    card.trigger.lastRunAt = new Date().toISOString();
  } else if (error !== 'waiting') {
    card.trigger.lastError = error;
  }
  saveAgents();
  pushBoard(cwd);
}

// Mac acordado enquanto houver tarefa recorrente ou com gatilho na coluna de um agente.
let awakeBlocker = null;
function updateKeepAwake() {
  const active =
    settings.keepAwake &&
    Object.entries(boards).some(([cwd, cards]) => cards.some((c) => (c.recurrence || c.trigger) && columnAgent(cwd, c)));
  if (active && awakeBlocker === null) awakeBlocker = powerSaveBlocker.start('prevent-app-suspension');
  if (!active && awakeBlocker !== null) {
    powerSaveBlocker.stop(awakeBlocker);
    awakeBlocker = null;
  }
}

ipcMain.handle('boards:delete', (_e, cwd, id) => {
  const card = (boards[cwd] || []).find((c) => c.id === id);
  if (card && !jiraDeletable(card)) return boards[cwd];
  return deleteCard(cwd, id);
});

function deleteCard(cwd, id) {
  const cards = saveBoard(cwd, (boards[cwd] || []).filter((c) => c.id !== id));
  store.writeDetails(id, '');
  return cards;
}

// ---------- Jira: as issues do filtro do escritório viram cards (ver jira.js) ----------
// O título e a descrição vêm do Jira e não mudam aqui; mover o card faz a transition lá.
// card.jira = { id, key, url, status: { name, category }, updated, gone?, error? }
// gone: a issue saiu do filtro. O card fica parado, com o link, e aí dá para apagar.

const JIRA_POLL_MS = 60 * 1000;
let jiraConnFile = null;
let jiraConnData = null; // { site, email, token } com o token já aberto
const jiraOffices = new Map(); // cwd -> { error, checkedAt, count }
const jiraPushing = new Set(); // ids dos cards com transition a caminho
let pollingJira = false;

// O token fica cifrado pelo sistema (Keychain no Mac). Sem isso, não guarda.
function loadJiraConn() {
  jiraConnFile = path.join(dataDir, 'jira.json');
  try {
    const saved = JSON.parse(fs.readFileSync(jiraConnFile, 'utf8'));
    const token = saved.token && safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(Buffer.from(saved.token, 'base64')) : '';
    jiraConnData = { site: jira.cleanSite(saved.site), email: String(saved.email || ''), token };
  } catch (err) {
    if (err.code !== 'ENOENT') console.error('mini-office: jira connection', err);
    jiraConnData = null;
  }
}

function saveJiraConn(conn) {
  if (!conn) {
    fs.rmSync(jiraConnFile, { force: true });
    jiraConnData = null;
    return;
  }
  const token = safeStorage.encryptString(conn.token).toString('base64');
  const tmp = `${jiraConnFile}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ site: conn.site, email: conn.email, token }, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, jiraConnFile);
  jiraConnData = conn;
}

const jiraConn = () => (jiraConnData?.site && jiraConnData.email && jiraConnData.token ? jiraConnData : null);
const jiraDeletable = (card) => !card.jira || !!card.jira.gone;

ipcMain.handle('jira:get', () => ({
  site: jiraConnData?.site || '',
  email: jiraConnData?.email || '',
  hasToken: !!jiraConnData?.token,
  canEncrypt: safeStorage.isEncryptionAvailable(),
}));

// Testa antes de guardar: token errado não fica salvo. Sem token novo, usa o que já tem.
ipcMain.handle('jira:connect', async (_e, raw) => {
  const site = jira.cleanSite(raw?.site);
  const email = String(raw?.email || '').trim();
  const token = String(raw?.token || '').trim() || (jiraConnData?.site === site && jiraConnData?.email === email ? jiraConnData.token : '');
  if (!site || !email || !token) return { error: 'missing' };
  if (!safeStorage.isEncryptionAvailable()) return { error: 'noEncryption' };
  try {
    const me = await jira.myself({ site, email, token });
    saveJiraConn({ site, email, token });
    setTimeout(pollJira, 500);
    return { ok: true, name: me?.displayName || email };
  } catch (err) {
    return { error: err.code || 'http', detail: err.message };
  }
});

ipcMain.handle('jira:disconnect', () => {
  saveJiraConn(null);
  jiraOffices.clear();
});

ipcMain.handle('jira:office', (_e, cwd) => ({
  connected: !!jiraConn(),
  defaultDone: jira.DEFAULT_DONE_STATUS,
  ...(jiraOffices.get(cwd) || {}),
}));

ipcMain.handle('jira:defaultJql', (_e, project) => {
  const key = jira.cleanProject(project);
  return key ? jira.defaultJql(key) : '';
});

async function pollJira() {
  const conn = jiraConn();
  if (pollingJira || !conn) return;
  pollingJira = true;
  try {
    for (const cwd of new Set([...Object.keys(offices), ...Object.keys(boards)])) {
      const cfg = offices[cwd]?.jira;
      if (!cfg) {
        if (unlinkJiraCards(cwd)) pushBoard(cwd); // o escritório deixou de usar o Jira
        continue;
      }
      const before = JSON.stringify(boards[cwd] || []);
      try {
        const count = await syncJiraOffice(conn, cwd, cfg);
        jiraOffices.set(cwd, { checkedAt: new Date().toISOString(), count });
      } catch (err) {
        console.error('mini-office: jira sync', cwd, err.message);
        jiraOffices.set(cwd, { error: err.code || 'http', detail: err.message, checkedAt: new Date().toISOString() });
      }
      if (JSON.stringify(boards[cwd] || []) !== before) pushBoard(cwd);
    }
  } finally {
    pollingJira = false;
  }
}

function unlinkJiraCards(cwd) {
  let changed = false;
  for (const card of boards[cwd] || []) {
    if (card.jira && !card.jira.gone) {
      card.jira.gone = true;
      changed = true;
    }
  }
  if (changed) saveAgents();
  return changed;
}

function writeJiraDetails(card, text) {
  const details = cleanCardDetails(text);
  store.writeDetails(card.id, details);
  if (details) card.hasDetails = true;
  else delete card.hasDetails;
}

// Traz a issue para o card. Uma transition a caminho manda mais que o status lido agora.
function applyJiraIssue(cwd, card, issue, doneStatus) {
  delete card.jira.gone;
  card.jira.url = issue.url;
  card.jira.key = issue.key;
  if (issue.updated !== card.jira.updated) {
    card.title = cleanCardTitle(issue.title) || issue.key;
    writeJiraDetails(card, issue.details);
    card.jira.updated = issue.updated;
  }
  if (jiraPushing.has(card.id)) return;
  const statusChanged = issue.status.name !== card.jira.status?.name;
  card.jira.status = issue.status;
  if (!statusChanged) return;
  delete card.jira.error;
  const column = jira.columnFor(issue.status, card.column, doneStatus);
  // Card sendo entregue a um agente agora: move no próximo sync.
  if (column !== card.column && !startingCards.has(card.id)) moveCard(cwd, card.id, column);
}

async function syncJiraOffice(conn, cwd, cfg) {
  const doneStatus = jira.doneStatusOf(cfg);
  const issues = await jira.search(conn, jira.officeJql(cfg));
  const before = JSON.stringify(boards[cwd] || []);
  const linked = new Map((boards[cwd] || []).filter((c) => c.jira).map((c) => [c.jira.id, c]));
  const added = [];
  for (const issue of issues) {
    const card = linked.get(issue.id);
    if (card) {
      linked.delete(issue.id);
      applyJiraIssue(cwd, card, issue, doneStatus);
      continue;
    }
    if (issue.status.category === 'done') continue; // já fechada: não entra
    const fresh = {
      id: crypto.randomUUID(),
      title: cleanCardTitle(issue.title) || issue.key,
      column: jira.columnFor(issue.status, null, doneStatus),
      createdAt: new Date().toISOString(),
      jira: { id: issue.id, key: issue.key, url: issue.url, status: issue.status, updated: issue.updated },
    };
    writeJiraDetails(fresh, issue.details); // o texto antes do quadro, como no boards:save
    added.push(fresh);
  }
  // Saíram do filtro (fechadas, reatribuídas, apagadas): lê o status uma última vez.
  for (const card of linked.values()) {
    if (card.jira.gone || jiraPushing.has(card.id)) continue;
    try {
      applyJiraIssue(cwd, card, await jira.getIssue(conn, card.jira.key), doneStatus);
    } catch (err) {
      if (err.code !== 'notFound' && err.code !== 'forbidden') throw err;
    }
    card.jira.gone = true;
  }
  const cards = [...(boards[cwd] || []), ...added];
  if (added.length || JSON.stringify(cards) !== before) saveBoard(cwd, cards);
  return issues.length;
}

// O card mudou de coluna aqui: faz a transition no Jira. Se o Jira recusar, o card volta.
async function pushJiraMove(cwd, card, from) {
  const conn = jiraConn();
  const cfg = offices[cwd]?.jira;
  if (!conn || !cfg || card.jira.gone) return;
  const doneStatus = jira.doneStatusOf(cfg);
  const column = card.column;
  if (jira.statusMatches(card.jira.status, column, doneStatus)) return;
  jiraPushing.add(card.id);
  try {
    let list = await jira.transitions(conn, card.jira.key);
    let tr = jira.pickTransition(list, column, doneStatus);
    // Workflow que não deixa pular etapa (To Do -> In Review): passa pelo In Progress antes.
    if (!tr && column !== 'me' && !jira.statusMatches(card.jira.status, 'me', doneStatus)) {
      const step = jira.pickTransition(list, 'me', doneStatus);
      if (step) {
        await jira.transition(conn, card.jira.key, step.id);
        card.jira.status = { name: step.name, category: step.category };
        list = await jira.transitions(conn, card.jira.key);
        tr = jira.pickTransition(list, column, doneStatus);
      }
    }
    if (!tr) throw new jira.JiraError('noTransition');
    await jira.transition(conn, card.jira.key, tr.id);
    card.jira.status = { name: tr.name, category: tr.category };
    delete card.jira.error;
    jiraPushing.delete(card.id);
    saveAgents();
  } catch (err) {
    console.error('mini-office: jira transition', card.jira.key, err.message);
    jiraPushing.delete(card.id);
    card.jira.error = err.code || 'http';
    // Volta para a coluna que combina com o status de lá (sem nova transition).
    const back = jira.statusMatches(card.jira.status, from, doneStatus) ? from : jira.columnFor(card.jira.status, from, doneStatus);
    if (card.column === column && (boards[cwd] || []).includes(card)) moveCard(cwd, card.id, back);
    else saveAgents();
  }
  pushBoard(cwd);
}

// Tag da tarefa em que o agente está (texto + link opcional). Não reinicia a sessão.
function normalizeUrl(raw) {
  const url = String(raw || '').trim();
  if (!url) return '';
  if (/^https?:\/\//i.test(url)) return url;
  if (/^[\w.-]+\.[a-z]{2,}(\/|$|:)/i.test(url)) return `https://${url}`;
  return '';
}

function setAgentTask(agent, task) {
  const text = String(task?.text || '').trim().slice(0, 60);
  const url = normalizeUrl(task?.url);
  agent.task = text || url ? { text: text || url, url } : null;
  saveAgents();
  return agent.task;
}

ipcMain.handle('agents:setTask', (_e, id, task) => {
  const agent = findAgent(id);
  if (!agent) return null;
  setAgentTask(agent, task);
  return publicAgent(agent);
});

ipcMain.handle('agents:delete', async (_e, id) => {
  stopAgent(id);
  const leaving = findAgent(id);
  if (leaving?.worktree) await worktrees.remove(leaving.worktree); // com trabalho sem commit, fica
  if (leaving && offices[leaving.cwd]?.mcpAccess) offices[leaving.cwd].mcpAccess = mcpAccess.withoutAgent(offices[leaving.cwd].mcpAccess, id);
  clearAttention(id);
  // As tarefas de quem saiu voltam para o To-do.
  for (const card of boards[findAgent(id)?.cwd] || []) {
    if (card.column !== id) continue;
    card.column = 'todo';
    delete card.startedAt;
  }
  agents = agents.filter((a) => a.id !== id);
  if (leaving) fs.rmSync(agentSkillsDir(leaving), { recursive: true, force: true });
  screens.close(id);
  saveAgents();
  if (leaving && providerOf(leaving) === 'codex') syncCodexSkills();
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
  const cards = Object.entries(boards).flatMap(([cwd, list]) =>
    list.map((card) => ({ cwd, card, details: card.hasDetails ? store.readDetails(card.id) : '' })),
  );
  return [...search.searchCards(cards, query, 10), ...search.searchSessions(sources, query, 40)];
});

ipcMain.handle('agents:usage', (_e, id) => {
  const agent = findAgent(id);
  return agent ? agentUsage(agent) : null;
});

ipcMain.handle('agents:start', async (_e, id, cols, rows, resume) => {
  const agent = findAgent(id);
  if (!agent || !(await prepareWorktree(agent))) return false;
  return startAgent(agent, cols, rows, { resume: !!resume });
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
ipcMain.handle('agents:stop', (_e, id) => stopAgent(id));

ipcMain.handle('agents:restart', async (_e, id, cols, rows) => {
  const agent = findAgent(id);
  if (!agent || folderMissing(agent.cwd)) return false; // não derruba a sessão sem poder voltar
  if (!(await prepareWorktree(agent))) return false;
  stopAgent(id);
  // Reinício por mudança no agente: a conversa continua.
  return startAgent(agent, cols, rows, { resume: true });
});

ipcMain.on('agents:viewing', (_e, id) => {
  viewingId = id || null;
  if (viewingId && windowFocused()) markSeen(viewingId);
});

ipcMain.on('pty:write', (_e, id, data) => {
  noteTyping(id, data);
  running.get(id)?.write(data);
  if (/\r$/.test(data) && data[0] !== '\x1b') customTurnStarted(id, '');
});

ipcMain.on('pty:resize', (_e, id, cols, rows) => {
  if (!(cols > 0 && rows > 0) || !running.has(id)) return;
  running.get(id).resize(cols, rows);
  screens.resize(id, cols, rows);
});

ipcMain.on('open:external', (_e, url) => {
  if (/^https?:\/\//.test(url)) shell.openExternal(url);
});

// ---------- Acesso pelo celular ----------
// A página do celular fica no GitHub Pages e conversa com o Mac por WebRTC, pareada por QR
// code (id do Mac no signaling + token). Uma janela invisível (src/remote-host) cuida do
// WebRTC; a autenticação e a API ficam em src/remote.js. A página lê os agentes e a tela do
// terminal de cada um e responde menus de aprovação e perguntas andando com as setas até a
// opção escolhida: o Enter puro escolheria a opção marcada, que nem sempre é "Yes" (no
// "confiar nesta pasta?" é "No, exit").

const REMOTE_PAGE_URL = process.env.MINI_OFFICE_REMOTE_URL || 'https://leandrocoder.github.io/mini-office/app/';

let remoteWin = null; // janela invisível do WebRTC
let remoteSignal = 'off'; // 'off' | 'connecting' | 'online' | 'offline' | 'idTaken'
let remoteCreds = null; // { token, hostId, signalToken }
let remoteFile = null;

const hostSend = (channel, ...args) => {
  if (remoteWin && !remoteWin.isDestroyed()) remoteWin.webContents.send(channel, ...args);
};
const remoteHub = remote.createRemote({
  api: remoteApi(),
  send: (key, text) => hostSend('rh:send', key, text),
  drop: (key) => hostSend('rh:drop', key),
});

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

function saveRemoteCreds() {
  fs.mkdirSync(path.dirname(remoteFile), { recursive: true });
  fs.writeFileSync(remoteFile, JSON.stringify(remoteCreds, null, 2), { mode: 0o600 });
}

function loadRemoteToken() {
  remoteFile = path.join(dataDir, 'remote.json');
  let saved = {};
  try {
    saved = JSON.parse(fs.readFileSync(remoteFile, 'utf8')) || {};
  } catch {}
  remoteCreds = {
    token: saved.token || remote.newToken(),
    hostId: /^[a-z0-9]{16,64}$/.test(saved.hostId || '') ? saved.hostId : `mo${remote.newId()}`,
    signalToken: saved.signalToken || remote.newId(16),
  };
  if (JSON.stringify(saved) !== JSON.stringify(remoteCreds)) saveRemoteCreds();
  remoteHub.setToken(remoteCreds.token);
}

function rotateRemoteToken() {
  remoteCreds.token = remote.newToken();
  saveRemoteCreds();
  remoteHub.setToken(remoteCreds.token);
}

function remoteConfig() {
  return { hostId: remoteCreds.hostId, signalToken: remoteCreds.signalToken };
}

function openRemoteWindow() {
  remoteSignal = 'connecting';
  remoteWin = new BrowserWindow({
    show: false,
    width: 320,
    height: 240,
    webPreferences: {
      preload: path.join(__dirname, 'remote-host', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  const w = remoteWin;
  w.loadFile(path.join(__dirname, 'remote-host', 'index.html'));
  // Se a janela cair, abre de novo (o celular reconecta sozinho).
  w.webContents.on('render-process-gone', () => {
    if (remoteWin === w) closeRemoteWindow();
    setTimeout(applyRemote, 2000);
  });
  w.on('closed', () => {
    if (remoteWin === w) {
      remoteWin = null;
      remoteHub.disconnectAll();
    }
  });
}

function closeRemoteWindow() {
  const w = remoteWin;
  remoteWin = null;
  remoteHub.disconnectAll();
  remoteSignal = 'off';
  if (w && !w.isDestroyed()) w.destroy();
}

const fromRemoteWin = (e) => remoteWin && !remoteWin.isDestroyed() && e.sender === remoteWin.webContents;
ipcMain.on('rh:ready', (e) => fromRemoteWin(e) && hostSend('rh:config', remoteConfig()));
ipcMain.on('rh:status', async (e, status) => {
  if (!fromRemoteWin(e)) return;
  remoteSignal = String(status);
  send('remote:status', await remoteStatus());
});
ipcMain.on('rh:open', (e, key, fps) => fromRemoteWin(e) && remoteHub.connect(String(key), fps || {}));
ipcMain.on('rh:message', async (e, key, text) => {
  if (!fromRemoteWin(e)) return;
  const had = remoteHub.clients();
  remoteHub.message(String(key), text);
  if (remoteHub.clients() !== had) send('remote:status', await remoteStatus()); // um celular entrou
});
ipcMain.on('rh:close', async (e, key) => {
  if (!fromRemoteWin(e)) return;
  const had = remoteHub.clients();
  remoteHub.disconnect(String(key));
  if (remoteHub.clients() !== had) send('remote:status', await remoteStatus());
});

async function applyRemote() {
  if (settings.remoteEnabled && !remoteWin && win) openRemoteWindow();
  else if (!settings.remoteEnabled && remoteWin) closeRemoteWindow();
  send('remote:status', await remoteStatus());
}

const remoteUrl = () => `${REMOTE_PAGE_URL}#h=${remoteCreds.hostId}&k=${remoteCreds.token}`;

async function remoteStatus() {
  const on = !!(settings.remoteEnabled && remoteWin);
  const url = on ? remoteUrl() : null;
  return {
    enabled: settings.remoteEnabled,
    signal: on ? remoteSignal : 'off',
    clients: remoteHub.clients(),
    page: REMOTE_PAGE_URL,
    qr: url ? await QRCode.toDataURL(url, { margin: 1, width: 240 }) : null,
  };
}

// Avisa o celular do que mudou; ele busca o resto. A tela de um agente muda muito:
// no máximo um aviso a cada 250 ms por agente.
let remoteAgentsTimer = null;
function remoteAgentsChanged() {
  if (remoteAgentsTimer) return;
  remoteAgentsTimer = setTimeout(() => {
    remoteAgentsTimer = null;
    remoteHub.broadcast('agents');
  }, 150);
}

const screenTimers = new Map();
function remoteScreenChanged(id) {
  if (screenTimers.has(id)) return;
  screenTimers.set(
    id,
    setTimeout(() => {
      screenTimers.delete(id);
      remoteHub.broadcast('screen', { id });
    }, 250),
  );
}

function remoteNotify(channel, args) {
  if (!remoteHub.clients()) return;
  switch (channel) {
    case 'pty:data':
      return remoteScreenChanged(args[0]);
    case 'agent:activity':
    case 'agent:attention':
    case 'agent:task':
    case 'agent:background':
    case 'pty:exit':
      return remoteAgentsChanged();
    case 'boards:updated':
    case 'boards:pending':
      return remoteHub.broadcast('boards');
    case 'notes:changed':
      if (args[0]?.cwd) remoteHub.broadcast('notes', { cwd: args[0].cwd });
      return;
  }
}

function remoteAgent(a) {
  const on = running.has(a.id);
  return {
    id: a.id,
    name: a.name,
    profession: a.profession || '',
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
// Interface da página do celular, que o carregador no GitHub Pages baixa daqui.
const remoteUi = createRemoteUi();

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

    ui: (body) => remoteUi.get(body),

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
    choose(id, n) {
      return chooseMenuOption(id, n);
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
      if (!running.has(id) && !win) return { error: 'noWindow' };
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
      if (!win) return { error: 'noWindow' };
      // Não espera o agente ficar pronto: uma pergunta na abertura (confiar na pasta)
      // segura o início, e o celular precisa ver a tela para responder.
      send('agent:autostart', id, { resume });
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
      const fields = ['name', 'cwd', 'profession', 'instructions', 'appearance', 'provider', 'model', 'effort', 'command', 'parked'];
      return { ...Object.fromEntries(fields.map((k) => [k, a[k]])), office: officeName(a.cwd) };
    },

    // Contrata pelo celular. Como no app, o agente novo já começa trabalhando.
    async create(body) {
      const cwd = String(body.cwd || '');
      if (!phoneOffices().includes(cwd)) return { error: 'noOffice' };
      const fields = phoneAgentFields(body);
      if (!fields.name) return { error: 'noName' };
      if (!win) return { error: 'noWindow' };
      const def = await createAgent({ ...fields, cwd, isolated: !!settings.worktreeDefault });
      send('agent:added', def);
      send('agent:autostart', def.id);
      remoteAgentsChanged();
      return { ok: true, id: def.id };
    },

    // Só mexe no que o formulário do celular mostra: worktree e bloqueios ficam como estão.
    async update(id, body) {
      if (!findAgent(id)) return null;
      const fields = phoneAgentFields(body);
      if (!fields.name) return { error: 'noName' };
      const result = await updateAgent(id, fields);
      send('agent:updated', result.agent, result.needsRestart);
      remoteAgentsChanged();
      return { ok: true, restarted: result.needsRestart };
    },

    boards: () => ({
      offices: Object.keys(boards).map((cwd) => {
        const columns = boardColumns(cwd);
        const known = new Set(columns.map((c) => c.id));
        const cards = boards[cwd].map((c) => ({
          id: c.id,
          title: c.title,
          column: known.has(c.column) ? c.column : 'todo',
          startedAt: c.startedAt || null,
          recurring: !!c.recurrence,
          hasDetails: !!c.hasDetails,
          starting: startingCards.has(c.id),
          run: c.run?.state || null,
          tokens: c.run?.tokens || null,
          from: c.from || null,
          jiraKey: c.jira?.key || null,
          jiraUrl: c.jira?.url || null,
        }));
        return { cwd, name: officeName(cwd), columns, cards };
      }),
    }),

    // Notas do escritório (as mesmas do painel de notas do app).
    notes(cwd) {
      if (!offices[cwd]) return null;
      return { cwd, notes: officeNotes(cwd).map((n) => ({ ...n, authorName: noteAuthorName(n) })) };
    },

    // Sem id cria uma nota sua; com id troca o texto (texto vazio apaga).
    setNote(cwd, id, rawText) {
      if (!offices[cwd]) return null;
      const text = cleanNotes(rawText);
      if (!id) {
        if (!text.trim()) return { ok: true };
        const note = newNote({ author: 'me', authorName: me.name }, text);
        (projectNotes[cwd] ||= []).unshift(note);
        notesChanged(cwd);
        return { ok: true, id: note.id };
      }
      const note = officeNotes(cwd).find((n) => n.id === id);
      if (!note) return null;
      if (text.trim()) {
        note.text = text;
        note.updatedAt = new Date().toISOString();
      } else projectNotes[cwd] = officeNotes(cwd).filter((n) => n !== note);
      notesChanged(cwd);
      return { ok: true, id: note.id };
    },

    async startCard(cwd, id) {
      if (!boards[cwd]?.some((c) => c.id === id)) return null;
      const promise = startBoardCard(cwd, id);
      pushBoard(cwd);
      const { error } = await promise;
      pushBoard(cwd);
      return error ? { error } : { ok: true };
    },
  };
}

ipcMain.handle('remote:status', () => remoteStatus());
ipcMain.handle('remote:rotate', async () => {
  rotateRemoteToken();
  return remoteStatus();
});

// ---------- Ciclo de vida ----------

function runSmoke() {
  const errors = [];
  const watch = (wc, label) =>
    wc.on('console-message', (e) => {
      if (e.level === 'error') errors.push(`${label}: ${e.message}`);
    });
  const finish = (result) => {
    process.stdout.write(`SMOKE ${result}\n`);
    app.exit(result === 'OK' ? 0 : 1);
  };
  setTimeout(() => finish('FAIL timeout'), 40000);
  watch(win.webContents, 'renderer');
  win.webContents.once('did-finish-load', () => {
    setTimeout(async () => {
      try {
        const ok = await win.webContents.executeJavaScript(`!!window.api && document.querySelectorAll('[data-i18n]').length > 0 && document.body.innerText.trim().length > 0`);
        if (!ok) return finish('FAIL renderer did not render');
        openRemoteWindow();
        watch(remoteWin.webContents, 'remote');
        await new Promise((r) => setTimeout(r, 2000));
        const hostOk = await remoteWin.webContents.executeJavaScript(`typeof MoRtc === 'object' && typeof window.remoteHost === 'object'`);
        if (!hostOk) return finish('FAIL remote window did not load');
        finish(errors.length ? `FAIL ${errors.join(' | ')}` : 'OK');
      } catch (err) {
        finish(`FAIL ${err.message}`);
      }
    }, 2500);
  });
}

const APP_ICON = path.join(__dirname, '..', 'build', 'icon.png');
const USAGE_REFRESH_MS = 15 * 60 * 1000;

app.whenReady().then(async () => {
  // No `npm start` o app roda dentro do Electron, que tem o ícone dele; troca pelo nosso.
  if (process.platform === 'darwin' && fs.existsSync(APP_ICON)) app.dock?.setIcon(APP_ICON);
  dataDir = prepareDataDir(app.getPath('userData'));
  loadUi();
  loadSettings();
  loadUsage();
  pages.handleProtocol(protocol, net);
  await startHookServer();
  loadAgents();
  loadRemoteToken();
  createWindow();
  applyRemote();
  reportStoreProblems();
  refreshUsage();
  // Sem agente respondendo (o Codex nunca responde aqui), os números ficariam parados.
  setInterval(refreshUsage, USAGE_REFRESH_MS);
  // Começa depois da janela carregar: a interface é quem inicia um agente que está fora.
  setInterval(runDueCards, RECURRING_TICK_MS);
  setTimeout(checkHours, 15000); // a interface precisa estar pronta para iniciar quem está fora
  setInterval(checkHours, HOURS_TICK_MS);
  setInterval(deliverReplies, 3000);
  setTimeout(pollTriggers, 20000);
  setInterval(pollTriggers, TRIGGER_POLL_MS);
  loadJiraConn();
  setTimeout(pollJira, 8000);
  setInterval(pollJira, JIRA_POLL_MS);
  updateKeepAwake();
  if (SMOKE) runSmoke();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  killAll();
  app.quit();
});

app.on('before-quit', () => {
  if (uiTimer) writeUi();
  killAll();
  closeRemoteWindow();
});
