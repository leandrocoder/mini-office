// PRs abertos em seu nome no repositório de um escritório, para os ícones da barra da direita.
// Usa o gh na pasta do escritório; o resultado fica em cache um pouco para não chamar o gh
// a cada troca de agente.
const { execFile } = require('child_process');

const CACHE_MS = 60 * 1000;
const FIELDS = 'number,title,url,isDraft,headRefName,reviewDecision,statusCheckRollup';
const FAILED = new Set(['FAILURE', 'ERROR', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE']);
const PENDING = new Set(['PENDING', 'QUEUED', 'IN_PROGRESS', 'WAITING', 'REQUESTED', 'EXPECTED']);

const cache = new Map(); // cwd -> { at, result, pending }

// Junta os checks do PR num estado só: fail, pending, pass ou none (sem checks).
function checksState(rollup) {
  const list = Array.isArray(rollup) ? rollup : [];
  if (!list.length) return 'none';
  const states = list.map((c) => String(c?.conclusion || c?.state || c?.status || '').toUpperCase());
  if (states.some((s) => FAILED.has(s))) return 'fail';
  if (states.some((s) => PENDING.has(s) || !s)) return 'pending';
  return 'pass';
}

function summarize(items) {
  if (!Array.isArray(items)) return [];
  return items
    .map((pr) => ({
      number: pr.number,
      title: String(pr.title || ''),
      url: String(pr.url || ''),
      branch: String(pr.headRefName || ''),
      draft: !!pr.isDraft,
      review: String(pr.reviewDecision || '').toLowerCase() || null, // approved, changes_requested, review_required
      checks: checksState(pr.statusCheckRollup),
    }))
    .filter((pr) => Number.isInteger(pr.number) && /^https:\/\//.test(pr.url))
    .sort((a, b) => b.number - a.number);
}

function query(cwd, env) {
  return new Promise((resolve) => {
    const args = ['pr', 'list', '--author', '@me', '--state', 'open', '--limit', '30', '--json', FIELDS];
    execFile('gh', args, { cwd, env, timeout: 60000, maxBuffer: 16 * 1024 * 1024 }, (err, out) => {
      if (err) return resolve({ error: /not found|ENOENT/i.test(String(err.message)) ? 'noGh' : 'failed', prs: [] });
      try {
        resolve({ prs: summarize(JSON.parse(out)) });
      } catch {
        resolve({ error: 'failed', prs: [] });
      }
    });
  });
}

// force: ignora o cache (o usuário acabou de abrir um PR, ou pediu para atualizar).
async function list(cwd, env, { force = false, now = Date.now(), run = query } = {}) {
  const hit = cache.get(cwd);
  if (hit?.pending) return hit.pending;
  if (!force && hit?.result && now - hit.at < CACHE_MS) return hit.result;
  const pending = Promise.resolve(run(cwd, env)).catch(() => ({ error: 'failed', prs: [] })).then((result) => {
    cache.set(cwd, { at: Date.now(), result });
    return result;
  });
  cache.set(cwd, { ...hit, pending });
  return pending;
}

module.exports = { list, summarize, checksState };
