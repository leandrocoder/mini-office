// Arquivos mandados pelo celular. Chegam em pedaços (base64) pela API do acesso remoto,
// porque cada mensagem do canal tem limite de tamanho. Ficam numa pasta por agente,
// fora do projeto, e o caminho vai junto da mensagem para o agente ler o arquivo.
const fs = require('fs');
const path = require('path');

const MAX_BYTES = 20 * 1024 * 1024;
const MAX_CHUNK = 192 * 1024; // em base64
const KEEP_MS = 7 * 24 * 60 * 60 * 1000;
const STALE_MS = 10 * 60 * 1000; // envio parado no meio

// Só letras, números, ponto, traço e espaço; sem caminho, sem começar com ponto.
function safeName(name) {
  const base = path.basename(String(name || '')).normalize('NFC');
  const clean = base
    .replace(/[^\p{L}\p{N}._ -]/gu, '_')
    .replace(/^[.\s]+/, '')
    .slice(-120)
    .trim();
  return clean || 'file';
}

function createUploads(rootDir) {
  const pending = new Map(); // `${agentId}/${uploadId}` -> { file, next, total, bytes, name, dir, at }

  const dirOf = (agentId) => path.join(rootDir, agentId);

  // A pasta já existe quando o agente abre (o Claude Code reclama de pasta que não existe).
  function ensureDir(agentId) {
    const dir = dirOf(agentId);
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch {}
    return dir;
  }

  function abort(key) {
    const p = pending.get(key);
    if (!p) return;
    pending.delete(key);
    fs.rmSync(p.file, { force: true });
  }

  function sweep(dir) {
    const now = Date.now();
    for (const [key, p] of pending) if (now - p.at > STALE_MS) abort(key);
    let names = [];
    try {
      names = fs.readdirSync(dir);
    } catch {
      return;
    }
    for (const n of names) {
      const f = path.join(dir, n);
      try {
        if (now - fs.statSync(f).mtimeMs > KEEP_MS) fs.rmSync(f, { force: true });
      } catch {}
    }
  }

  // Um pedaço: { uploadId, index, total, name, data }. Os pedaços vêm em ordem.
  // Devolve { ok, done: false } ou, no último, { ok, done: true, path }.
  function chunk(agentId, body) {
    const uploadId = String(body.uploadId || '');
    const index = Number(body.index);
    const total = Number(body.total);
    const data = typeof body.data === 'string' ? body.data : '';
    if (!/^[\w-]{6,40}$/.test(uploadId) || !Number.isInteger(index) || !Number.isInteger(total)) return { error: 'uploadFailed' };
    if (total < 1 || total > Math.ceil((MAX_BYTES * 4) / 3 / MAX_CHUNK) + 1 || index < 0 || index >= total) return { error: 'uploadFailed' };
    if (data.length > MAX_CHUNK || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) return { error: 'uploadFailed' };

    const key = `${agentId}/${uploadId}`;
    const dir = dirOf(agentId);
    let p = pending.get(key);
    if (index === 0) {
      if (p) abort(key);
      fs.mkdirSync(dir, { recursive: true });
      sweep(dir);
      p = { file: path.join(dir, `.${uploadId}.part`), next: 0, total, bytes: 0, name: safeName(body.name), dir, at: Date.now() };
      fs.writeFileSync(p.file, '');
      pending.set(key, p);
    }
    if (!p || p.next !== index || p.total !== total) {
      abort(key);
      return { error: 'uploadFailed' };
    }
    const buf = Buffer.from(data, 'base64');
    p.bytes += buf.length;
    if (p.bytes > MAX_BYTES) {
      abort(key);
      return { error: 'tooBig' };
    }
    fs.appendFileSync(p.file, buf);
    p.next++;
    p.at = Date.now();
    if (p.next < total) return { ok: true, done: false };

    pending.delete(key);
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-');
    let final = path.join(p.dir, `${stamp}-${p.name}`);
    for (let n = 2; fs.existsSync(final); n++) final = path.join(p.dir, `${stamp}-${n}-${p.name}`);
    fs.renameSync(p.file, final);
    return { ok: true, done: true, path: final };
  }

  return { chunk, dirOf, ensureDir, rootDir };
}

module.exports = { createUploads, safeName, MAX_BYTES, MAX_CHUNK };
