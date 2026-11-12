// Consumo de tokens por agente, lido do histórico das sessões (.jsonl).
// Claude: cada resposta tem message.usage; a mesma resposta pode aparecer em várias
// linhas (uma por bloco), então conta uma vez por message.id.
// Codex: eventos token_count com last_token_usage (o input inclui o que veio do cache).
// "Tokens" = entrada nova + saída + escrita no cache. A leitura do cache aparece à parte:
// ela é grande e barata, e somada esconderia o resto.
const fs = require('fs');

const cache = new Map(); // arquivo -> { size, rest, entries, seen }

function fromClaude(entry, seen) {
  if (entry?.type !== 'assistant' || !entry.message?.usage) return null;
  const id = entry.message.id || entry.uuid;
  if (id && seen.has(id)) return null;
  if (id) seen.add(id);
  const u = entry.message.usage;
  return {
    at: Date.parse(entry.timestamp) || 0,
    input: u.input_tokens || 0,
    output: u.output_tokens || 0,
    cacheWrite: u.cache_creation_input_tokens || 0,
    cacheRead: u.cache_read_input_tokens || 0,
  };
}

function fromCodex(entry) {
  const u = entry?.type === 'event_msg' && entry.payload?.type === 'token_count' ? entry.payload.info?.last_token_usage : null;
  if (!u) return null;
  const cached = u.cached_input_tokens || 0;
  return {
    at: Date.parse(entry.timestamp) || 0,
    input: Math.max(0, (u.input_tokens || 0) - cached),
    output: u.output_tokens || 0,
    cacheWrite: u.cache_write_input_tokens || 0,
    cacheRead: cached,
  };
}

// Entradas de consumo de um arquivo. Só lê o que entrou desde a última vez.
function readUsage(file) {
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    return [];
  }
  let c = cache.get(file);
  if (!c || stat.size < c.size) c = { size: 0, rest: '', entries: [], seen: new Set() };
  if (stat.size > c.size) {
    const fd = fs.openSync(file, 'r');
    try {
      const buf = Buffer.alloc(stat.size - c.size);
      fs.readSync(fd, buf, 0, buf.length, c.size);
      const lines = (c.rest + buf.toString('utf8')).split('\n');
      c.rest = lines.pop(); // linha ainda sendo escrita
      for (const line of lines) {
        if (!line.includes('usage') && !line.includes('token_count')) continue;
        let entry;
        try {
          entry = JSON.parse(line);
        } catch {
          continue;
        }
        const got = fromClaude(entry, c.seen) || fromCodex(entry);
        if (got) c.entries.push(got);
      }
    } finally {
      fs.closeSync(fd);
    }
    c.size = stat.size;
  }
  cache.set(file, c);
  return c.entries;
}

// Soma as entradas no intervalo [from, to) (em ms).
function sum(entries, from = 0, to = Infinity) {
  const out = { input: 0, output: 0, cacheWrite: 0, cacheRead: 0, tokens: 0 };
  for (const e of entries) {
    if (e.at < from || e.at >= to) continue;
    out.input += e.input;
    out.output += e.output;
    out.cacheWrite += e.cacheWrite;
    out.cacheRead += e.cacheRead;
  }
  out.tokens = out.input + out.output + out.cacheWrite;
  return out;
}

const startOfDay = (now) => {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};

// Hoje, últimos 7 dias e tudo, somando os arquivos das sessões do agente.
function agentSummary(files, now = Date.now()) {
  const entries = files.flatMap((f) => readUsage(f));
  return {
    today: sum(entries, startOfDay(now)),
    week: sum(entries, now - 7 * 24 * 3600 * 1000),
    all: sum(entries),
  };
}

// 1234 -> "1.2k", 3400000 -> "3.4M"
function short(n) {
  if (n < 1000) return String(n);
  if (n < 1e6) return `${(n / 1000).toFixed(n < 1e4 ? 1 : 0)}k`;
  return `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)}M`;
}

module.exports = { readUsage, sum, agentSummary, short, startOfDay };
