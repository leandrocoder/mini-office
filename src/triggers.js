// Gatilhos do GitHub num card: o app consulta o gh de tempos em tempos, no repositório do
// escritório, e entrega o card ao agente da coluna quando aparece algo novo.
//   ciFailed        um PR aberto seu com algum check falhando (de novo a cada commit novo)
//   reviewRequested um PR pedindo a sua revisão
//   issueAssigned   uma issue aberta atribuída a você
// Na primeira consulta, o que já existe só é registrado: o gatilho é para o que aparecer depois.
const { execFile } = require('child_process');

const TYPES = ['ciFailed', 'reviewRequested', 'issueAssigned'];
const SEEN_MAX = 300;
const FAILED = new Set(['FAILURE', 'ERROR', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE']);

const QUERIES = {
  ciFailed: ['pr', 'list', '--author', '@me', '--state', 'open', '--json', 'number,title,url,headRefOid,statusCheckRollup'],
  reviewRequested: ['pr', 'list', '--search', 'review-requested:@me', '--state', 'open', '--json', 'number,title,url'],
  issueAssigned: ['issue', 'list', '--assignee', '@me', '--state', 'open', '--json', 'number,title,url'],
};

const checkFailed = (c) => FAILED.has(String(c?.conclusion || '').toUpperCase()) || FAILED.has(String(c?.state || '').toUpperCase());

// Eventos que o JSON do gh descreve: [{ key, title, url, number }].
function events(type, items) {
  if (!Array.isArray(items)) return [];
  if (type === 'ciFailed') {
    return items
      .filter((pr) => (pr.statusCheckRollup || []).some(checkFailed))
      .map((pr) => ({ key: `ci:${pr.number}:${pr.headRefOid || ''}`, number: pr.number, title: pr.title, url: pr.url }));
  }
  const prefix = type === 'reviewRequested' ? 'rr' : 'issue';
  return items.map((x) => ({ key: `${prefix}:${x.number}`, number: x.number, title: x.title, url: x.url }));
}

// O que é novo desde a última consulta. trigger: { type, seen?: [keys] }.
// Devolve { fresh: [eventos novos], seen: [keys atualizadas] }.
function diff(trigger, found) {
  const keys = found.map((e) => e.key);
  if (!trigger.seen) return { fresh: [], seen: keys.slice(-SEEN_MAX) }; // primeira consulta: só registra
  const seen = new Set(trigger.seen);
  const fresh = found.filter((e) => !seen.has(e.key));
  return { fresh, seen: [...trigger.seen, ...fresh.map((e) => e.key)].slice(-SEEN_MAX) };
}

function cleanTrigger(raw, previous) {
  if (!raw || !TYPES.includes(raw.type)) return null;
  // Mudou o tipo: começa do zero (a próxima consulta só registra).
  if (previous?.type === raw.type) return previous;
  return { type: raw.type };
}

function query(type, cwd, env) {
  return new Promise((resolve) => {
    execFile('gh', QUERIES[type], { cwd, env, timeout: 60000, maxBuffer: 16 * 1024 * 1024 }, (err, out, stderr) => {
      if (err) return resolve({ error: /not found|ENOENT/i.test(String(err.message)) ? 'noGh' : 'failed', detail: String(stderr || err.message).trim() });
      try {
        resolve({ items: JSON.parse(out) });
      } catch {
        resolve({ error: 'failed' });
      }
    });
  });
}

// Texto que vai junto com o card quando o gatilho dispara.
function describe(type, e) {
  return { ciFailed: 'CI failed on PR', reviewRequested: 'Review requested on PR', issueAssigned: 'Issue assigned to you' }[type] + ` #${e.number}: ${e.title}\n${e.url}`;
}

module.exports = { TYPES, events, diff, cleanTrigger, query, describe };
