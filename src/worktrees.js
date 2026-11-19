// Worktree por agente: cada agente que pede isolamento trabalha num checkout próprio do
// repositório (git worktree), num branch mini-office/<nome>, criado a partir do branch em
// que o repo estava. Assim dois agentes na mesma pasta não brigam por arquivos, index e
// branch. Aqui também ficam as mudanças do agente (diff), commit, push, PR e merge.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');

const DIFF_MAX = 600 * 1024; // diff maior que isso aparece cortado
const UNTRACKED_PREVIEW_MAX = 64 * 1024;

function run(cmd, args, { cwd, timeout = 30000, env } = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { cwd, timeout, env, maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ ok: !err, out: String(stdout || ''), err: String(stderr || err?.message || '').trim() });
    });
  });
}

const git = (dir, args, opts) => run('git', ['-C', dir, ...args], opts);

async function gitOut(dir, args) {
  const r = await git(dir, args);
  return r.ok ? r.out.trim() : null;
}

// "Ana Clara!" -> "ana-clara"
function slug(name) {
  return (
    String(name || '')
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'agent'
  );
}

const real = (p) => {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return p;
  }
};

const branchOf = (dir) => gitOut(dir, ['symbolic-ref', '--short', '-q', 'HEAD']);

// Onde o worktree de um agente fica: <base>/<repo>-<hash da raiz>/<nome>-<id>.
function worktreePath(baseDir, root, agent) {
  const hash = crypto.createHash('sha1').update(root).digest('hex').slice(0, 6);
  return path.join(baseDir, `${path.basename(root)}-${hash}`, `${slug(agent.name)}-${agent.id.slice(0, 4)}`);
}

async function listedWorktrees(root) {
  const out = (await gitOut(root, ['worktree', 'list', '--porcelain'])) || '';
  return out
    .split('\n')
    .filter((l) => l.startsWith('worktree '))
    .map((l) => real(l.slice(9)));
}

// Cria (ou reaproveita) o worktree do agente. A pasta do agente pode ser uma subpasta do
// repo: o agente trabalha na mesma subpasta dentro do worktree.
// Devolve { root, path, cwd, branch, base } ou { error: 'notRepo' | 'detached' | 'failed', detail }.
async function ensure({ baseDir, agent, existing, prefix = 'mini-office/' }) {
  const root = await gitOut(agent.cwd, ['rev-parse', '--show-toplevel']);
  if (!root) return { error: 'notRepo' };
  const rel = path.relative(real(root), real(agent.cwd));
  const wtPath = existing?.root === root && existing.path ? existing.path : worktreePath(baseDir, root, agent);
  const branch = existing?.root === root && existing.branch ? existing.branch : `${prefix}${slug(agent.name)}-${agent.id.slice(0, 4)}`;

  if (fs.existsSync(wtPath) && (await listedWorktrees(root)).includes(real(wtPath))) {
    return { root, path: wtPath, cwd: path.join(wtPath, rel), branch, base: existing?.base || (await branchOf(root)) };
  }
  // Pasta sobrando de um worktree que o git esqueceu: libera o registro antigo.
  await git(root, ['worktree', 'prune']);

  const base = (existing?.root === root && existing.base) || (await branchOf(root));
  if (!base) return { error: 'detached' };
  fs.mkdirSync(path.dirname(wtPath), { recursive: true });
  const hasBranch = (await git(root, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`])).ok;
  const r = hasBranch
    ? await git(root, ['worktree', 'add', wtPath, branch])
    : await git(root, ['worktree', 'add', '-b', branch, wtPath, base]);
  if (!r.ok) return { error: 'failed', detail: r.err };
  return { root, path: wtPath, cwd: path.join(wtPath, rel), branch, base, created: true };
}

// Tira o worktree se ele não tem nada sem commit. O branch fica (pode ter trabalho).
async function remove(wt) {
  if (!wt?.root || !wt.path) return { ok: true };
  const r = await git(wt.root, ['worktree', 'remove', wt.path]);
  return r.ok ? { ok: true } : { error: 'dirty', detail: r.err };
}

// ---------- Mudanças ----------

const STATUS = { M: 'modified', A: 'added', D: 'deleted', R: 'renamed', C: 'copied', T: 'modified', U: 'conflict' };

// Diff de um texto novo (arquivo sem histórico) no formato do git, para aparecer junto.
function untrackedDiff(dir, file) {
  let text;
  try {
    const buf = fs.readFileSync(path.join(dir, file));
    if (buf.includes(0)) return `diff --git a/${file} b/${file}\nnew file\nBinary file\n`;
    text = buf.subarray(0, UNTRACKED_PREVIEW_MAX).toString('utf8');
  } catch {
    return '';
  }
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return [`diff --git a/${file} b/${file}`, 'new file', `--- /dev/null`, `+++ b/${file}`, `@@ -0,0 +1,${lines.length} @@`, ...lines.map((l) => `+${l}`)].join('\n') + '\n';
}

// As mudanças de um checkout. Com base (worktree), o que mudou desde o ponto em que o branch
// saiu dela, commits e trabalho sem commit; sem base, só o que ainda não tem commit.
// Com only (caminhos relativos à raiz), só esses arquivos: os que o agente editou.
async function changes({ dir, base, only }) {
  const root = await gitOut(dir, ['rev-parse', '--show-toplevel']);
  if (!root) return { error: 'notRepo' };
  const branch = await branchOf(root);
  const from = base ? await gitOut(root, ['merge-base', base, 'HEAD']) : 'HEAD';
  const hasHead = !!(await gitOut(root, ['rev-parse', '--verify', '-q', 'HEAD']));
  const against = from && hasHead ? [from] : [];
  const paths = only ? ['--', ...only] : [];

  const nameStatus = only && !only.length ? '' : (await gitOut(root, ['diff', '--name-status', '-M', ...against, ...paths])) || '';
  const files = nameStatus
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [code, ...names] = line.split('\t');
      return { status: STATUS[code[0]] || 'modified', path: names[names.length - 1], from: names.length > 1 ? names[0] : undefined };
    });
  const untracked =
    only && !only.length ? [] : ((await gitOut(root, ['ls-files', '--others', '--exclude-standard', ...paths])) || '').split('\n').filter(Boolean);
  for (const file of untracked) files.push({ status: 'untracked', path: file });

  let diff = files.length ? (await git(root, ['diff', '-M', '--no-color', ...against, ...paths])).out : '';
  for (const file of untracked) {
    if (diff.length > DIFF_MAX) break;
    diff += untrackedDiff(root, file);
  }
  const truncated = diff.length > DIFF_MAX;
  if (truncated) diff = diff.slice(0, DIFF_MAX);

  const commits = base
    ? ((await gitOut(root, ['log', '--format=%h%x09%s', `${base}..HEAD`])) || '').split('\n').filter(Boolean).map((l) => {
        const [hash, ...rest] = l.split('\t');
        return { hash, subject: rest.join('\t') };
      })
    : [];
  const dirty = only ? files.length > 0 : !!(await gitOut(root, ['status', '--porcelain']));
  const upstream = await gitOut(root, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
  const unpushed = upstream ? Number(await gitOut(root, ['rev-list', '--count', '@{u}..HEAD'])) || 0 : null;
  return { root, branch, base: base || null, files, diff, truncated, commits, dirty, upstream, unpushed };
}

// Commit de tudo, ou com only, só desses arquivos (o que já estava no index de outros fica lá).
async function commitAll(dir, message, only) {
  const msg = String(message || '').trim();
  if (!msg) return { error: 'emptyMessage' };
  if (only && !only.length) return { error: 'nothingToCommit' };
  const paths = only ? ['--', ...only] : [];
  const add = await git(dir, ['add', '-A', ...paths]);
  if (!add.ok) return { error: 'failed', detail: add.err };
  if ((await git(dir, ['diff', '--cached', '--quiet', ...paths])).ok) return { error: 'nothingToCommit' };
  const r = await git(dir, ['commit', '-m', msg, ...paths]);
  return r.ok ? { ok: true } : { error: 'failed', detail: r.err };
}

async function push(dir, env) {
  const branch = await branchOf(dir);
  if (!branch) return { error: 'detached' };
  const r = await git(dir, ['push', '-u', 'origin', branch], { timeout: 120000, env });
  return r.ok ? { ok: true } : { error: 'failed', detail: r.err };
}

// Abre o PR do branch atual com o gh (o título e o texto vêm dos commits). Faz push antes.
async function createPr(dir, { base, env, draft = false }) {
  const pushed = await push(dir, env);
  if (pushed.error) return pushed;
  const args = ['pr', 'create', '--fill', ...(draft ? ['--draft'] : []), ...(base ? ['--base', base] : [])];
  const r = await run('gh', args, { cwd: dir, timeout: 120000, env });
  if (r.ok) return { ok: true, url: r.out.trim().split('\n').pop() };
  // Já existe um PR para o branch: devolve o endereço dele.
  const existing = r.err.match(/https:\/\/\S+\/pull\/\d+/);
  if (existing) return { ok: true, url: existing[0], existed: true };
  return { error: /not found|ENOENT/i.test(r.err) ? 'noGh' : 'failed', detail: r.err };
}

// Leva o branch do agente para o branch base, no checkout principal. Só com o checkout
// principal limpo e na base, e sem trabalho do agente sem commit. Conflito desfaz o merge.
async function mergeIntoBase(wt) {
  if (!wt?.root || !wt.branch || !wt.base) return { error: 'notWorktree' };
  if (await gitOut(wt.path, ['status', '--porcelain'])) return { error: 'agentDirty' };
  if ((await branchOf(wt.root)) !== wt.base) return { error: 'baseNotCheckedOut' };
  if (await gitOut(wt.root, ['status', '--porcelain', '--untracked-files=no'])) return { error: 'baseDirty' };
  const r = await git(wt.root, ['merge', '--no-ff', '--no-edit', wt.branch]);
  if (r.ok) return { ok: true };
  await git(wt.root, ['merge', '--abort']);
  return { error: 'conflict', detail: r.err };
}

// Prefixo de branch aceito: letras, números, ".", "_", "-" e "/", sem começar com "/" ou "-".
const cleanPrefix = (p) => {
  const v = String(p ?? '').trim();
  return /^(?![/-])[\w./-]{0,40}$/.test(v) && !v.includes('..') && !v.includes('//') ? v : null;
};

module.exports = { cleanPrefix, slug, worktreePath, ensure, remove, changes, commitAll, push, createPr, mergeIntoBase };
