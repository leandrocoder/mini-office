// Consumo das contas do Claude e do Codex (limites de 5 horas e 7 dias), por perfil.
// Duas fontes alimentam o mesmo estado: a consulta às CLIs ao abrir o app
// (usage-probe.js) e o `rate_limits` que o Claude Code entrega à status line a cada
// resposta. O app não lê credenciais nem chama a API.

const WINDOWS = { five_hour: 'fiveHour', seven_day: 'sevenDay' };

// Cada perfil tem sua própria conta. O perfil é a pasta acima de projects/ no
// caminho do histórico: ~/.claude-personal/projects/<projeto>/<sessão>.jsonl
function accountOf(transcriptPath) {
  const m = typeof transcriptPath === 'string' && transcriptPath.match(/([^/]+)\/projects\/[^/]+\/[^/]+$/);
  return m ? m[1] : '.claude';
}

function readWindows(rateLimits) {
  const windows = {};
  for (const [key, name] of Object.entries(WINDOWS)) {
    const w = rateLimits?.[key];
    if (!Number.isFinite(w?.used_percentage) || !Number.isFinite(w?.resets_at)) continue;
    windows[name] = {
      percent: Math.min(100, Math.max(0, w.used_percentage)),
      resetsAt: w.resets_at * 1000,
    };
  }
  return windows;
}

// A consulta só informa o reinício arredondado no minuto ou na hora, e duas janelas
// diferentes ficam horas distantes.
const SAME_WINDOW_MS = 60 * 60 * 1000;

// Junta o payload da status line ao estado. Devolve o novo estado, ou null se ele
// não traz limites. Uma sessão parada pode repetir um número antigo: na mesma
// janela, o consumo só sobe.
function merge(state, payload, now = Date.now()) {
  const windows = readWindows(payload?.rate_limits);
  if (!Object.keys(windows).length) return null;

  const account = accountOf(payload.transcript_path);
  const next = { ...state[account]?.windows };
  for (const [name, w] of Object.entries(windows)) {
    const prev = next[name];
    const same = prev?.resetsAt && Math.abs(prev.resetsAt - w.resetsAt) < SAME_WINDOW_MS;
    const percent = same ? Math.max(prev.percent, w.percent) : w.percent;
    next[name] = { percent, resetsAt: w.resetsAt };
  }
  return { ...state, [account]: { ...state[account], status: 'ok', windows: next, updatedAt: now } };
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

// "Nov 6 at 7:09pm (America/Sao_Paulo)", "Nov 9 at 11pm (...)" ou só "7:09pm (...)".
// A CLI escreve no fuso desta máquina. Devolve null se não entender o texto.
function parseReset(text, now = Date.now()) {
  const m = text?.match(/^(?:([a-z]{3})[a-z]*\.?\s+(\d{1,2})(?:,?\s+(\d{4}))?)?(?:\s*(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*([ap])m)?/i);
  if (!m || (!m[1] && !m[4])) return null;

  let hour = 0;
  if (m[4]) hour = (Number(m[4]) % 12) + (m[6].toLowerCase() === 'p' ? 12 : 0);
  const minute = Number(m[5] || 0);
  const today = new Date(now);
  if (!m[1]) {
    const date = new Date(today.getFullYear(), today.getMonth(), today.getDate(), hour, minute);
    if (date.getTime() < now) date.setDate(date.getDate() + 1);
    return date.getTime();
  }
  const month = MONTHS.indexOf(m[1].toLowerCase());
  if (month < 0) return null;
  const date = new Date(Number(m[3]) || today.getFullYear(), month, Number(m[2]), hour, minute);
  // Sem ano no texto, uma data bem no passado só pode ser do ano que vem (dezembro -> janeiro).
  if (!m[3] && date.getTime() < now - 24 * 60 * 60 * 1000) date.setFullYear(date.getFullYear() + 1);
  return date.getTime();
}

const CLAUDE_LINES = { fiveHour: /^Current session:\s*(.*)$/m, sevenDay: /^Current week \(all models\):\s*(.*)$/m };

// Lê o texto de `claude -p /usage`. Uma janela sem uso pode vir sem data de reinício.
function parseClaudeUsage(text) {
  const windows = {};
  if (typeof text !== 'string') return windows;
  for (const [name, re] of Object.entries(CLAUDE_LINES)) {
    const m = text.match(re)?.[1].match(/^(\d+(?:\.\d+)?)% used(?:\s*·\s*resets\s+(.+))?/);
    if (!m) continue;
    windows[name] = { percent: Math.min(100, Number(m[1])), resetsAt: parseReset(m[2]) };
  }
  return windows;
}

const CODEX_WINDOWS = { 300: 'fiveHour', 10080: 'sevenDay' };

// Lê o rateLimits de account/rateLimits/read do Codex. A janela é identificada pela
// duração: um plano pode ter só a semanal, e aí ela vem como primary.
function readCodexWindows(rateLimits) {
  const windows = {};
  for (const w of [rateLimits?.primary, rateLimits?.secondary]) {
    const name = CODEX_WINDOWS[w?.windowDurationMins];
    if (!name || !Number.isFinite(w.usedPercent)) continue;
    windows[name] = {
      percent: Math.min(100, Math.max(0, w.usedPercent)),
      resetsAt: Number.isFinite(w.resetsAt) ? w.resetsAt * 1000 : null,
    };
  }
  return windows;
}

// Grava o resultado da consulta de uma instalação. Com erro, mantém os últimos
// números; sem login ou sem assinatura, não há o que mostrar.
function applyProbe(state, install, result, now = Date.now()) {
  const entry = { ...state[install.account], provider: install.provider, status: result.status };
  if (result.email) entry.email = result.email;
  if (result.plan) entry.plan = result.plan;
  if (result.status === 'ok') {
    entry.windows = result.windows;
    entry.updatedAt = now;
  } else if (result.status !== 'error') {
    delete entry.windows;
    delete entry.updatedAt;
  }
  return { ...state, [install.account]: entry };
}

// Marca as instalações encontradas e tira as que sumiram. Entradas sem provider só
// vieram da status line (perfil fora da home, por exemplo) e ficam como estão.
function syncInstalls(state, installs) {
  const found = new Set(installs.map((i) => i.account));
  const next = {};
  for (const [account, entry] of Object.entries(state)) {
    if (found.has(account) || !entry.provider) next[account] = entry;
  }
  for (const { account, provider } of installs) {
    next[account] = { ...next[account], provider, status: 'loading' };
  }
  return next;
}

function setLabel(state, account, label) {
  if (!state[account]) return state;
  const entry = { ...state[account] };
  const clean = String(label ?? '').trim().slice(0, 40);
  if (clean) entry.label = clean;
  else delete entry.label;
  return { ...state, [account]: entry };
}

// Cor que a pessoa escolheu para a conta (o medidor da barra de status). Vazio volta à cor padrão.
function setColor(state, account, color) {
  if (!state[account]) return state;
  const entry = { ...state[account] };
  if (/^#[0-9a-f]{6}$/i.test(color ?? '')) entry.color = color.toLowerCase();
  else delete entry.color;
  return { ...state, [account]: entry };
}

module.exports = { accountOf, merge, parseReset, parseClaudeUsage, readCodexWindows, applyProbe, syncInstalls, setLabel, setColor };
