// Checkpoints: uma foto da pasta de trabalho (arquivos com e sem commit, menos os
// ignorados) tirada a cada pedido que o agente recebe. Fica num commit solto, guardado
// em refs/mini-office/checkpoints/<chave>/<hora>, sem mexer no branch, no index nem no
// stash. Voltar a um checkpoint deixa os arquivos e o branch como estavam naquela hora.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');

const PREFIX = 'refs/mini-office/checkpoints';
const KEEP = 40; // por chave

const ID_ENV = {
  GIT_AUTHOR_NAME: 'Mini Office',
  GIT_AUTHOR_EMAIL: 'mini-office@localhost',
  GIT_COMMITTER_NAME: 'Mini Office',
  GIT_COMMITTER_EMAIL: 'mini-office@localhost',
};

function git(dir, args, extraEnv) {
  return new Promise((resolve) => {
    execFile('git', ['-C', dir, ...args], { env: { ...process.env, ...extraEnv }, timeout: 60000, maxBuffer: 64 * 1024 * 1024 }, (err, out, stderr) =>
      resolve({ ok: !err, out: String(out || '').trim(), err: String(stderr || err?.message || '').trim() }),
    );
  });
}

const safeKey = (key) => String(key).replace(/[^\w-]/g, '_');

// Árvore com o estado atual dos arquivos, montada num index temporário.
async function snapshotTree(root) {
  const index = path.join(os.tmpdir(), `mo-index-${crypto.randomBytes(6).toString('hex')}`);
  const env = { GIT_INDEX_FILE: index };
  try {
    const head = await git(root, ['rev-parse', '--verify', '-q', 'HEAD']);
    if (head.ok) await git(root, ['read-tree', 'HEAD'], env);
    const add = await git(root, ['add', '-A', '.'], env);
    if (!add.ok) return null;
    const tree = await git(root, ['write-tree'], env);
    return tree.ok ? { tree: tree.out, head: head.ok ? head.out : null } : null;
  } finally {
    fs.rmSync(index, { force: true });
  }
}

async function list(dir, key) {
  const r = await git(dir, [
    'for-each-ref',
    '--sort=-refname',
    '--format=%(objectname)%09%(refname)%09%(creatordate:iso-strict)%09%(contents:subject)',
    `${PREFIX}/${safeKey(key)}/`,
  ]);
  if (!r.ok || !r.out) return [];
  return r.out.split('\n').map((l) => {
    const [id, ref, at, ...label] = l.split('\t');
    return { id, ref, at, label: label.join('\t') };
  });
}

// Tira uma foto. Se nada mudou desde a última, não cria outra. Devolve o checkpoint ou null.
async function create(dir, key, label, keep = KEEP) {
  const top = await git(dir, ['rev-parse', '--show-toplevel']);
  if (!top.ok) return null;
  const root = top.out;
  const snap = await snapshotTree(root);
  if (!snap) return null;
  const [last] = await list(root, key);
  if (last) {
    const lastTree = await git(root, ['rev-parse', `${last.id}^{tree}`]);
    const lastParent = await git(root, ['rev-parse', '-q', '--verify', `${last.id}^`]);
    if (lastTree.out === snap.tree && (lastParent.ok ? lastParent.out : null) === snap.head) return last;
  }
  const msg = String(label || 'checkpoint').replace(/\s+/g, ' ').trim().slice(0, 120) || 'checkpoint';
  const commit = await git(root, ['commit-tree', snap.tree, ...(snap.head ? ['-p', snap.head] : []), '-m', msg], ID_ENV);
  if (!commit.ok) return null;
  // A hora no nome mantém a ordem; o contador evita colisão no mesmo milissegundo.
  const ref = `${PREFIX}/${safeKey(key)}/${String(Date.now()).padStart(15, '0')}-${crypto.randomBytes(2).toString('hex')}`;
  if (!(await git(root, ['update-ref', ref, commit.out])).ok) return null;
  await prune(root, key, keep);
  return { id: commit.out, ref, label: msg };
}

async function prune(dir, key, keep = KEEP) {
  for (const old of (await list(dir, key)).slice(keep)) await git(dir, ['update-ref', '-d', old.ref]);
}

// Volta ao checkpoint: antes tira uma foto do estado atual (para poder desfazer), põe o
// branch de volta no commit daquela hora e deixa os arquivos iguais aos da foto.
async function restore(dir, key, id, beforeLabel = 'before restore', keep = KEEP) {
  const top = await git(dir, ['rev-parse', '--show-toplevel']);
  if (!top.ok) return { error: 'notRepo' };
  const root = top.out;
  const known = (await list(root, key)).some((c) => c.id === id);
  if (!known) return { error: 'notFound' };
  const before = await create(root, key, beforeLabel, Math.max(keep, 2));
  if (!before) return { error: 'failed' };

  const parent = await git(root, ['rev-parse', '-q', '--verify', `${id}^`]);
  const head = await git(root, ['rev-parse', '-q', '--verify', 'HEAD']);
  if (parent.ok && head.ok && parent.out !== head.out) {
    const reset = await git(root, ['reset', '-q', '--mixed', parent.out]);
    if (!reset.ok) return { error: 'failed', detail: reset.err };
  }
  // Arquivos que existem agora e não existiam na foto saem.
  const now = await git(root, ['ls-files', '-z', '-co', '--exclude-standard']);
  const then = await git(root, ['ls-tree', '-r', '-z', '--name-only', id]);
  const inSnapshot = new Set(then.out.split('\0').filter(Boolean));
  for (const file of now.out.split('\0').filter(Boolean)) {
    if (!inSnapshot.has(file)) fs.rmSync(path.join(root, file), { force: true });
  }
  if (inSnapshot.size) {
    const co = await git(root, ['checkout', id, '--', '.']);
    if (!co.ok) return { error: 'failed', detail: co.err };
  }
  await git(root, ['reset', '-q']); // index igual ao HEAD: o que mudou fica como mudança sem commit
  return { ok: true, before: before.id };
}

module.exports = { create, list, restore, prune, PREFIX };
