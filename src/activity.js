// Atividade dos agentes: traduz os eventos dos hooks do Claude Code em uma
// frase curta que sempre começa com emoji, e lê as últimas tarefas do
// histórico da sessão (.jsonl).
const fs = require('fs');
const path = require('path');
const { t } = require('./i18n');
const { entryText } = require('./search');

const base = (p) => (p ? path.basename(String(p)) : '');

// ---------- Tipo de arquivo ----------

const DESIGN_EXT = /\.(css|scss|sass|less|svg|png|jpe?g|gif|webp|ico|fig|sketch|psd|ai)$/i;
const WRITING_EXT = /\.(md|mdx|txt|rst|adoc|docx?|tex)$/i;
const DATA_EXT = /\.(json|ya?ml|toml|ini|env|csv|xml|plist|lock)$/i;
const TEST_FILE = /(^|[./_-])(test|spec)s?([./_-]|$)|__tests__/i;

function describeFileEdit(file, isNew) {
  const name = base(file);
  const vars = { file: name };
  if (TEST_FILE.test(name)) return { emoji: '🧪', text: t('activity.writingTests', vars) };
  if (DESIGN_EXT.test(name)) return { emoji: '🎨', text: t('activity.designing', vars) };
  if (WRITING_EXT.test(name)) return { emoji: '✍️', text: t('activity.writing', vars) };
  if (DATA_EXT.test(name)) return { emoji: '⚙️', text: t('activity.configuring', vars) };
  return { emoji: '🧑‍💻', text: t(isNew ? 'activity.creating' : 'activity.coding', vars) };
}

// ---------- Comandos de terminal ----------

const BASH_RULES = [
  [/\b(jest|vitest|mocha|pytest|rspec|phpunit|go test|cargo test|npm (run )?test|yarn test|pnpm test)\b/, '🧪', 'activity.bash.tests'],
  [/\bgit (commit|push|pull|merge|rebase|checkout|switch|stash)\b/, '🌿', 'activity.bash.gitChange'],
  [/\bgit (status|diff|log|show|blame)\b/, '🌿', 'activity.bash.gitCheck'],
  [/\bgh (pr|issue|run|api)\b/, '🐙', 'activity.bash.github'],
  [/\b(npm|yarn|pnpm|bun) (install|add|i|ci)\b|\bpip3? install\b|\bbrew install\b|\bcargo add\b/, '📦', 'activity.bash.install'],
  [/\b(npm|yarn|pnpm|bun) run (build|compile)|\b(tsc|webpack|vite build|esbuild|make|cargo build|go build)\b/, '🏗️', 'activity.bash.build'],
  [/\b(npm|yarn|pnpm|bun) (run )?(dev|start)\b|\b(vite|next dev|electron)\b/, '🚀', 'activity.bash.start'],
  [/\b(eslint|prettier|ruff|black|rubocop|stylelint)\b|\b(npm|yarn|pnpm) (run )?lint\b/, '🧹', 'activity.bash.lint'],
  [/\b(docker|kubectl|terraform|vercel|fly|heroku)\b|\bdeploy\b/, '🚢', 'activity.bash.deploy'],
  [/\b(curl|wget|http)\b/, '🌐', 'activity.bash.network'],
  [/\b(psql|mysql|sqlite3|mongosh|redis-cli)\b/, '🗄️', 'activity.bash.database'],
  [/\b(ffmpeg|convert|magick|sips)\b/, '🎬', 'activity.bash.media'],
  [/^\s*(ls|cat|head|tail|find|tree|grep|rg|wc)\b/, '🔍', 'activity.bash.explore'],
  [/\b(mkdir|mv|cp|rm|touch|chmod)\b/, '🗂️', 'activity.bash.files'],
];

function describeBash(input) {
  const cmd = String(input?.command || '');
  for (const [re, emoji, key] of BASH_RULES) if (re.test(cmd)) return { emoji, text: t(key) };
  if (input?.description) return { emoji: '💻', text: String(input.description) };
  return { emoji: '💻', text: t('activity.runningCommand') };
}

// ---------- Ferramentas ----------

// Item da lista de tarefas do Claude em andamento ("Refatorando o login...").
function activeTodo(input) {
  if (typeof input?.activeForm === 'string' && input.activeForm.trim()) return input.activeForm.trim();
  const todos = Array.isArray(input?.todos) ? input.todos : [];
  const doing = todos.find((t) => t && t.status === 'in_progress' && (t.activeForm || t.content));
  return doing ? String(doing.activeForm || doing.content).trim() : '';
}

function describeTool(tool, input = {}) {
  const todo = activeTodo(input);
  if (todo) return { emoji: emojiForText(todo), text: todo };

  switch (tool) {
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit':
      return describeFileEdit(input.file_path || input.notebook_path, false);
    case 'Write':
      return describeFileEdit(input.file_path, true);
    case 'apply_patch': {
      // Ferramenta de edição do Codex: o arquivo vem dentro do texto do patch.
      const [, action, file] = String(input.command || '').match(/^\*\*\* (Add|Update|Delete) File: (.+)$/m) || [];
      return describeFileEdit(file, action === 'Add');
    }
    case 'Read':
      return { emoji: '📖', text: t('activity.reading', { file: base(input.file_path) || t('activity.aFile') }) };
    case 'Grep':
    case 'Glob':
    case 'LS':
      return { emoji: '🔍', text: t('activity.searchingCode') };
    case 'Bash':
      return describeBash(input);
    case 'WebSearch':
      return { emoji: '🌐', text: t('activity.webSearch') };
    case 'WebFetch':
      return { emoji: '🌐', text: t('activity.webFetch') };
    case 'Task':
    case 'Agent':
      return {
        emoji: '🤝',
        text: input.description ? t('activity.delegatingTo', { task: input.description }) : t('activity.delegating'),
      };
    case 'TodoWrite':
    case 'TaskCreate':
    case 'TaskUpdate':
      return { emoji: '📋', text: t('activity.organizingTasks') };
    case 'AskUserQuestion':
      return { emoji: '🙋', text: t('activity.question') };
    case 'ExitPlanMode':
      return { emoji: '🗺️', text: t('activity.plan') };
    default:
      if (String(tool).startsWith('mcp__')) {
        return { emoji: '🔌', text: t('activity.using', { tool: String(tool).split('__')[1] || t('activity.anIntegration') }) };
      }
      return { emoji: '🛠️', text: t('activity.using', { tool }) };
  }
}

// ---------- Pedido do usuário (antes da primeira ferramenta) ----------

const TEXT_RULES = [
  [/refator|refactor|reorganiz|limpa(r|ndo)? o c[oó]digo|clean ?up/i, '🛠️', 'activity.prompt.refactor'],
  [/\bbug|erro|error|corrig|conserta|fix|quebr|falh|crash/i, '🐛', 'activity.prompt.bug'],
  [/test(e|ar|s)?\b|spec\b|cobertura|coverage/i, '🧪', 'activity.prompt.test'],
  [/desenh|design|layout|visual|\bcss\b|estilo|cor(es)?\b|[ií]cone|logo|tela|interface|\bui\b|ux\b|anima/i, '🎨', 'activity.prompt.design'],
  [/escrev|redig|texto|artigo|post|e-?mail|roteiro|copy|legenda|readme|documenta|\bdocs?\b/i, '✍️', 'activity.prompt.write'],
  [/pesquis|research|investig|compar|descobr|procur/i, '🔎', 'activity.prompt.research'],
  [/revis|review|analis|audit/i, '👀', 'activity.prompt.review'],
  [/deploy|publica|lan[cç]a|release/i, '🚢', 'activity.prompt.release'],
  [/explic|entend|como funciona|o que [eé]|por que|\?$/i, '💡', 'activity.prompt.explain'],
  [/plan(o|eja|ejar)|arquitet|estrat[eé]g/i, '🗺️', 'activity.prompt.plan'],
  [/traduz|translat/i, '🌍', 'activity.prompt.translate'],
  [/cri(a|e|ar)|implement|adicion|fa[cç]a|constr[oó]i|build|feature|funcionalidade/i, '🧑‍💻', 'activity.prompt.code'],
];

function emojiForText(text) {
  for (const [re, emoji] of TEXT_RULES) if (re.test(text)) return emoji;
  return '⚡';
}

function describePrompt(prompt) {
  const text = String(prompt || '');
  for (const [re, emoji, key] of TEXT_RULES) if (re.test(text)) return { emoji, text: t(key) };
  return { emoji: '💭', text: t('activity.prompt.thinking') };
}

// ---------- Eventos dos hooks ----------

// Devolve a nova atividade, ou undefined para manter a atual.
function describeHook(event) {
  switch (event?.hook_event_name) {
    case 'UserPromptSubmit':
      return describePrompt(event.prompt);
    case 'PreToolUse':
      return describeTool(event.tool_name, event.tool_input);
    case 'Notification':
      return /permiss|permission|approv/i.test(event.message || '')
        ? { emoji: '✋', key: 'approval', text: t('activity.approval') }
        : { emoji: '🔔', key: 'calling', text: t('activity.calling') };
    case 'Stop':
      return { emoji: '☕', key: 'idle', text: t('activity.idle') };
    case 'SessionStart':
      return { emoji: '👋', key: 'arrived', text: t('activity.arrived') };
    default:
      return undefined;
  }
}

// ---------- Últimas tarefas (histórico da sessão) ----------

const MAX_READ = 8 * 1024 * 1024; // lê no máximo os últimos 8 MB do arquivo

function readTail(file) {
  const { size } = fs.statSync(file);
  const start = Math.max(0, size - MAX_READ);
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    const text = buf.toString('utf8');
    return start > 0 ? text.slice(text.indexOf('\n') + 1) : text;
  } finally {
    fs.closeSync(fd);
  }
}

function promptText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  if (content.some((b) => b?.type === 'tool_result')) return '';
  return content
    .filter((b) => b?.type === 'text')
    .map((b) => b.text)
    .join('\n');
}

// Pedidos reais do usuário, do mais recente para o mais antigo.
function recentTasks(file, limit = 6) {
  if (!file) return [];
  let raw;
  try {
    raw = readTail(file);
  } catch {
    return [];
  }
  const tasks = [];
  for (const line of raw.split('\n')) {
    if (!line.includes('"type":"user"') && !line.includes('"type": "user"')) continue;
    let o;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    if (o.type !== 'user' || o.isMeta || o.isSidechain) continue;
    const text = promptText(o.message?.content).trim();
    // Comandos (/clear...), saídas locais e interrupções não são tarefas.
    if (!text || text.startsWith('<') || text.startsWith('[Request interrupted')) continue;
    const firstLine = text.split('\n').find((l) => l.trim()) || text;
    const short = firstLine.length > 140 ? firstLine.slice(0, 137).trimEnd() + '…' : firstLine;
    tasks.push({ ...describePrompt(text), text: short, at: o.timestamp || null });
  }
  return tasks.reverse().slice(0, limit);
}

// ---------- Conversa (para o chat do celular) ----------

const CHAT_READ = 2 * 1024 * 1024;
const CHAT_TEXT_MAX = 6000;

// Últimas mensagens da sessão: seus pedidos e o texto das respostas, sem ferramentas.
// Respostas seguidas do agente viram uma mensagem só. [{ role, text, at }]
function recentChat(file, limit = 60) {
  if (!file) return [];
  let raw;
  try {
    const { size } = fs.statSync(file);
    const start = Math.max(0, size - CHAT_READ);
    const fd = fs.openSync(file, 'r');
    try {
      const buf = Buffer.alloc(size - start);
      fs.readSync(fd, buf, 0, buf.length, start);
      raw = buf.toString('utf8');
      if (start > 0) raw = raw.slice(raw.indexOf('\n') + 1);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return [];
  }
  const out = [];
  for (const line of raw.split('\n')) {
    if (!line) continue;
    let o;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    const got = entryText(o);
    if (!got) continue;
    const text = got.text.trim();
    if (got.role === 'user' && text.startsWith('[Request interrupted')) continue;
    const last = out[out.length - 1];
    if (got.role === 'assistant' && last?.role === 'assistant') {
      last.text = `${last.text}\n\n${text}`;
      last.at = o.timestamp || last.at;
    } else {
      out.push({ role: got.role, text, at: o.timestamp || null });
    }
  }
  return out.slice(-limit).map((m) => (m.text.length > CHAT_TEXT_MAX ? { ...m, text: `…${m.text.slice(-CHAT_TEXT_MAX)}` } : m));
}

module.exports = { describeHook, describeTool, describePrompt, recentTasks, recentChat };
