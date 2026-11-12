// Busca no histórico: pedidos e respostas de todas as sessões dos agentes (.jsonl do
// Claude e do Codex) e os cards do quadro. Sem índice: lê os arquivos na hora, do mais
// recente ao mais antigo, e para quando tem resultados suficientes.
const fs = require('fs');

const PER_FILE = 4; // trechos por sessão, para os resultados não virem todos da mesma
const SNIPPET = 160;
const FILE_MAX = 64 * 1024 * 1024;

const fold = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

// Texto de uma linha do histórico: { role, text } ou null.
function entryText(entry) {
  if (entry?.isMeta || entry?.isSidechain) return null;
  if (entry?.type === 'user' || entry?.type === 'assistant') {
    const c = entry.message?.content;
    const text = typeof c === 'string' ? c : Array.isArray(c) ? c.filter((b) => b.type === 'text').map((b) => b.text).join('\n') : '';
    if (!text.trim() || (entry.type === 'user' && text.trimStart().startsWith('<'))) return null;
    return { role: entry.type, text };
  }
  const p = entry?.payload;
  if (entry?.type === 'response_item' && p?.type === 'message' && (p.role === 'user' || p.role === 'assistant') && Array.isArray(p.content)) {
    const text = p.content.filter((b) => b.type === 'input_text' || b.type === 'output_text').map((b) => b.text).join('\n');
    if (!text.trim() || text.trimStart().startsWith('<')) return null;
    return { role: p.role, text };
  }
  return null;
}

// Trecho em volta da primeira ocorrência, numa linha só.
function snippet(text, query) {
  const flat = text.replace(/\s+/g, ' ').trim();
  const at = fold(flat).indexOf(fold(query));
  if (at < 0) return flat.slice(0, SNIPPET);
  const start = Math.max(0, at - 50);
  const out = flat.slice(start, start + SNIPPET);
  return `${start > 0 ? '…' : ''}${out}${start + SNIPPET < flat.length ? '…' : ''}`;
}

// sources: [{ file, agentId }]. Devolve [{ kind: 'session', agentId, role, snippet, at }].
function searchSessions(sources, query, limit = 40) {
  const q = fold(query).trim();
  if (q.length < 2) return [];
  const withTime = sources
    .map((s) => {
      try {
        const st = fs.statSync(s.file);
        return st.size <= FILE_MAX ? { ...s, mtime: st.mtimeMs } : null;
      } catch {
        return null;
      }
    })
    .filter(Boolean)
    .sort((a, b) => b.mtime - a.mtime);
  const hits = [];
  for (const src of withTime) {
    if (hits.length >= limit) break;
    let text;
    try {
      text = fs.readFileSync(src.file, 'utf8');
    } catch {
      continue;
    }
    const found = [];
    for (const line of text.split('\n')) {
      // Filtro rápido antes do JSON: o texto pode ter acento escapado (ç), então
      // só pula a linha se ela não tiver o termo nem escapes.
      if (!line || (!fold(line).includes(q) && !line.includes('\\u'))) continue;
      let entry;
      try {
        entry = JSON.parse(line);
      } catch {
        continue;
      }
      const got = entryText(entry);
      if (!got || !fold(got.text).includes(q)) continue;
      found.push({ kind: 'session', agentId: src.agentId, role: got.role, snippet: snippet(got.text, query), at: entry.timestamp || null });
    }
    hits.push(...found.slice(-PER_FILE).reverse()); // os mais recentes da sessão
  }
  return hits.slice(0, limit);
}

// cards: [{ cwd, card, details }]. Devolve [{ kind: 'card', cwd, cardId, title, snippet, at }].
function searchCards(cards, query, limit = 20) {
  const q = fold(query).trim();
  if (q.length < 2) return [];
  return cards
    .filter(({ card, details }) => fold(card.title).includes(q) || fold(details).includes(q))
    .slice(0, limit)
    .map(({ cwd, card, details }) => ({
      kind: 'card',
      cwd,
      cardId: card.id,
      title: card.title,
      snippet: fold(card.title).includes(q) ? '' : snippet(details, query),
      at: card.createdAt || null,
    }));
}

module.exports = { searchSessions, searchCards, entryText, snippet, fold };
