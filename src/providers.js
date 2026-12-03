// O que muda entre as ferramentas que rodam um agente (Claude Code e Codex):
// troca de ferramenta, argumentos do Codex e onde ficam as sessões dele.
const fs = require('fs');
const path = require('path');

// 'custom': qualquer outra CLI de agente (Gemini, Aider, Amp, Cursor...), com o comando
// escrito no agente. Sem hooks: o app deduz o estado pela saída do terminal.
const PROVIDERS = ['claude', 'codex', 'custom'];
const MODELS = ['haiku', 'sonnet', 'opus', 'fable'];
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

// Agentes criados antes de existir a escolha são do Claude.
const providerOf = (agent) => (PROVIDERS.includes(agent.provider) ? agent.provider : 'claude');

// A lista de modelos do Codex muda com a conta e a versão, então só confere o formato.
function cleanModel(provider, model) {
  if (provider !== 'claude') return typeof model === 'string' && /^[\w.:\/-]{1,80}$/.test(model) ? model : '';
  return MODELS.includes(model) ? model : '';
}

const PARKED_FIELDS = ['sessionId', 'sessionAt', 'snapshotPrompt', 'model', 'effort'];

// Uma conversa não passa de uma ferramenta para a outra. A atual fica guardada e, ao
// voltar, continua de onde parou.
function switchProvider(agent, next) {
  const current = providerOf(agent);
  if (next === current) return;
  const parked = { ...agent.parked, [current]: {} };
  for (const field of PARKED_FIELDS) parked[current][field] = agent[field];
  const restored = parked[next] || {};
  delete parked[next];
  for (const field of PARKED_FIELDS) agent[field] = restored[field];
  agent.sessionId = restored.sessionId || null;
  agent.provider = next;
  agent.parked = parked;
}

// ---------- Argumentos do Codex ----------

// Sequência que o Codex manda para o terminal quando o campo aceita texto. Só sai depois
// dos diálogos de confiança. O SessionStart não serve: ele só dispara no primeiro pedido.
const CODEX_READY_MARK = '\x1b]7501;state=idle';

const CODEX_HOOK_URL_ENV = 'MINI_OFFICE_HOOK_URL';

// O Codex pede confirmação para cada comando de hook novo. A URL muda a cada abertura do
// app (porta e token), então vem do ambiente: o comando é sempre igual e só pergunta uma vez.
const CODEX_HOOK_COMMAND = `curl -s -m 2 -o /dev/null -X POST -H 'Content-Type: application/json' --data-binary @- "$${CODEX_HOOK_URL_ENV}" >/dev/null 2>&1 || true`;

const CODEX_HOOKS = [
  ['SessionStart', false],
  ['UserPromptSubmit', false],
  ['PreToolUse', true],
  ['PermissionRequest', true],
  ['PostToolUse', true],
  ['Stop', false],
  ['Interrupt', false],
];

// O valor de -c é TOML; o texto em JSON é uma string TOML válida.
const toml = JSON.stringify;

function codexHookConfig(event, withMatcher) {
  const matcher = withMatcher ? 'matcher="*",' : '';
  return `hooks.${event}=[{${matcher}hooks=[{type="command",command=${toml(CODEX_HOOK_COMMAND)}}]}]`;
}

// resumeId: sessão para continuar. mcpUrl: null quando o servidor de hooks não subiu.
// skillsConfig: valor de -c com as skills ligadas/desligadas (ver skills.codexConfig).
function codexArgs({ model, effort, persona, resumeId, mcpUrl, skillsConfig }) {
  // Sem o daemon compartilhado: cada agente precisa de um processo com o próprio ambiente.
  const args = ['--no-daemon'];
  if (resumeId) args.push('resume', resumeId);
  if (model) args.push('-m', model);
  const config = (value) => args.push('-c', value);
  if (effort) config(`model_reasoning_effort=${toml(effort)}`);
  if (persona) config(`developer_instructions=${toml(persona)}`);
  if (skillsConfig) config(skillsConfig);
  if (mcpUrl) {
    config(`mcp_servers.mini-office.url=${toml(mcpUrl)}`);
    // As ferramentas da equipe não pedem aprovação: delegar é o trabalho delas.
    config('mcp_servers.mini-office.default_tools_approval_mode="approve"');
    for (const [event, withMatcher] of CODEX_HOOKS) config(codexHookConfig(event, withMatcher));
  }
  return args;
}

// ---------- Outra CLI ----------

// Monta o comando de uma CLI qualquer: {model} e {effort} viram os escolhidos no agente
// (ou somem com a opção que vem antes, se vazios) e {persona_file} o arquivo com a persona.
function customCommand(template, { model, effort, personaFile, quote }) {
  let cmd = String(template || '').trim();
  const fill = (key, value) => {
    if (value) cmd = cmd.replaceAll(`{${key}}`, quote(value));
    else cmd = cmd.replace(new RegExp(`\\s*--?[\\w-]+[ =]\\{${key}\\}`, 'g'), '').replaceAll(`{${key}}`, '');
  };
  fill('model', model);
  fill('effort', effort);
  fill('persona_file', personaFile);
  return cmd.trim();
}

// Traduz os eventos do Codex para os nomes que o resto do app já entende.
function normalizeCodexEvent(event) {
  switch (event?.hook_event_name) {
    case 'PermissionRequest':
      return { ...event, hook_event_name: 'Notification', message: 'permission' };
    case 'PostToolUse':
      // Depois de uma aprovação, é o único sinal de que ele voltou a trabalhar.
      return { ...event, hook_event_name: 'PreToolUse' };
    case 'Interrupt':
      return { ...event, hook_event_name: 'Stop' };
    default:
      return event;
  }
}

// ---------- Instalações do Codex ----------

function codexHomes(home, env = process.env) {
  const homes = new Set();
  if (env.CODEX_HOME) homes.add(env.CODEX_HOME);
  for (const name of fs.readdirSync(home)) {
    if (name === '.codex' || name.startsWith('.codex-')) homes.add(path.join(home, name));
  }
  return homes;
}

function findInTree(dir, suffix) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const found = findInTree(full, suffix);
      if (found) return found;
    } else if (entry.name.endsWith(suffix)) {
      return full;
    }
  }
  return null;
}

// sessions/AAAA/MM/DD/rollout-<data>-<id>.jsonl
function findCodexSession(homes, sessionId) {
  for (const home of homes) {
    const file = findInTree(path.join(home, 'sessions'), `-${sessionId}.jsonl`);
    if (file) return file;
  }
  return null;
}

// Modelos que o Codex mostra no seletor dele, do cache que ele mesmo mantém.
function codexModels(homes) {
  const models = new Set();
  for (const home of homes) {
    try {
      const cache = JSON.parse(fs.readFileSync(path.join(home, 'models_cache.json'), 'utf8'));
      for (const model of cache.models || []) {
        if (model.visibility === 'list' && cleanModel('codex', model.slug)) models.add(model.slug);
      }
    } catch {
      // sem cache nessa instalação
    }
  }
  return [...models];
}

module.exports = {
  PROVIDERS,
  MODELS,
  EFFORTS,
  CODEX_READY_MARK,
  CODEX_HOOK_URL_ENV,
  providerOf,
  cleanModel,
  switchProvider,
  codexArgs,
  normalizeCodexEvent,
  customCommand,
  codexHomes,
  findCodexSession,
  codexModels,
};
