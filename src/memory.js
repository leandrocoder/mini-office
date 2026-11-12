// Memória do Claude Code de um projeto: <perfil>/projects/<pasta com tudo que não é
// letra ou número trocado por "-">/memory. Um MEMORY.md de índice (uma linha por
// memória, com link para o arquivo) e um .md por memória, com frontmatter
// (name, description, metadata.type) e o corpo.
const fs = require('fs');
const path = require('path');

const INDEX = 'MEMORY.md';
const MAX_BYTES = 512 * 1024; // arquivos maiores aparecem cortados

const claudeProjectName = (cwd) => cwd.replace(/[^a-zA-Z0-9]/g, '-');
const memoryDir = (configDir, cwd) => path.join(configDir, 'projects', claudeProjectName(cwd), 'memory');

// "texto \"assim\"" -> texto "assim"; 'it''s' -> it's.
function unquote(v) {
  if (/^".*"$/.test(v)) return v.slice(1, -1).replace(/\\(["\\])/g, '$1');
  if (/^'.*'$/.test(v)) return v.slice(1, -1).replace(/''/g, "'");
  return v;
}

// Frontmatter simples de YAML: "chave: valor" no topo e um nível de aninhamento
// ("metadata:" seguido de "  type: x"). O que não entender, ignora.
function parseFrontmatter(text) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
  if (!m) return { meta: {}, body: text };
  const meta = {};
  let parent = null;
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^(\s*)([\w.-]+):\s*(.*)$/);
    if (!kv) continue;
    const [, indent, key, raw] = kv;
    const value = unquote(raw.trim());
    if (!indent) {
      parent = value ? null : key;
      if (value) meta[key] = value;
      else meta[key] = meta[key] || {};
    } else if (parent && typeof meta[parent] === 'object') {
      meta[parent][key] = value;
    }
  }
  return { meta, body: text.slice(m[0].length) };
}

// Arquivos citados no índice, na ordem, com o texto do link: "- [Título](arquivo.md) — gancho".
function parseIndex(text) {
  const seen = new Set();
  const out = [];
  for (const m of text.matchAll(/\[([^\]]*)\]\(([^)\s]+\.md)\)/g)) {
    const file = path.basename(decodeURIComponent(m[2]));
    if (file === INDEX || seen.has(file)) continue;
    seen.add(file);
    out.push({ file, title: m[1].trim() });
  }
  return out;
}

function readText(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(MAX_BYTES);
    const n = fs.readSync(fd, buf, 0, MAX_BYTES, 0);
    return { text: buf.subarray(0, n).toString('utf8'), truncated: fs.fstatSync(fd).size > MAX_BYTES };
  } finally {
    fs.closeSync(fd);
  }
}

function readEntry(dir, file, title) {
  const full = path.join(dir, file);
  let read;
  try {
    read = readText(full);
  } catch {
    return { file, path: full, name: title || file, description: '', type: '', missing: true, content: '' };
  }
  const { meta } = parseFrontmatter(read.text);
  const type = String(meta.metadata?.type || meta.type || '');
  return {
    file,
    path: full,
    name: String(meta.name || title || file.replace(/\.md$/, '')),
    title: title || '',
    description: String(meta.description || ''),
    type,
    content: read.text,
    truncated: read.truncated,
  };
}

// Memória de um perfil: índice primeiro, depois as memórias na ordem do índice e
// por último os .md que o índice não cita. null quando a pasta não existe ou está vazia.
function readMemoryDir(dir) {
  let files;
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith('.md'));
  } catch {
    return null;
  }
  if (!files.length) return null;
  const present = new Set(files);
  const entries = [];
  let order = [];
  if (present.has(INDEX)) {
    const index = readEntry(dir, INDEX);
    entries.push({ ...index, name: INDEX, type: 'index', description: '' });
    order = parseIndex(index.content);
  }
  const listed = new Set(order.map((o) => o.file));
  for (const { file, title } of order) entries.push(readEntry(dir, file, title));
  for (const file of files.sort()) {
    if (file !== INDEX && !listed.has(file)) entries.push({ ...readEntry(dir, file), unlisted: present.has(INDEX) });
  }
  return { dir, entries };
}

// Memória de uma pasta em todos os perfis do Claude (~/.claude, ~/.claude-personal...).
// Devolve os perfis que têm memória e as pastas onde ela ficaria.
function listMemory(cwd, configDirs) {
  const profiles = [];
  const dirs = [];
  for (const configDir of configDirs) {
    const dir = memoryDir(configDir, cwd);
    dirs.push(dir);
    const found = readMemoryDir(dir);
    if (found) profiles.push({ profile: path.basename(configDir), ...found });
  }
  return { cwd, profiles, dirs };
}

module.exports = { listMemory, readMemoryDir, parseFrontmatter, parseIndex, memoryDir, claudeProjectName };
