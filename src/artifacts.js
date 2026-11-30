// Artefatos dos escritórios, num lugar só: as páginas HTML locais (a pasta de artefatos de
// cada agente) e as publicadas no claude.ai (achadas nas sessões dos agentes, nas chamadas à
// ferramenta Artifact). O índice guarda em artifacts.json o escritório e o agente de cada
// artefato: começa com o agente que criou e o escritório dele, e a pessoa pode trocar os dois.
// Um artefato online fica no índice mesmo que a sessão que o criou suma.

const fs = require('fs');
const path = require('path');

const ONLINE_URL = /^https:\/\/claude\.ai\/(?:code\/)?artifact\/[A-Za-z0-9-]{6,}$/;
const URL_IN_TEXT = /https:\/\/claude\.ai\/(?:code\/)?artifact\/[A-Za-z0-9-]{6,}/;
const NOT_PUBLISH = new Set(['list', 'read', 'quickstart', 'delete', 'open', 'pin', 'unpin']);

const textOf = (content) =>
  typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.map((b) => (typeof b?.text === 'string' ? b.text : '')).join('\n')
      : '';

const titleFromPath = (file) => (typeof file === 'string' && file ? path.basename(file).replace(/\.[^.]+$/, '') : '');

// Artefatos publicados numa sessão do Claude Code (o texto do .jsonl), um por URL, com o
// título e a hora da última publicação.
function parseTranscript(text) {
  if (typeof text !== 'string' || !text.includes('"Artifact"')) return [];
  const uses = new Map(); // id da chamada -> input
  const found = new Map(); // url -> artefato
  for (const line of text.split('\n')) {
    if (!line.includes('"Artifact"') && !line.includes('tool_result')) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    const blocks = entry?.message?.content;
    if (!Array.isArray(blocks)) continue;
    for (const block of blocks) {
      if (block?.type === 'tool_use' && block.name === 'Artifact') {
        const input = block.input || {};
        if (!NOT_PUBLISH.has(input.action) && !input.asset) uses.set(block.id, input);
        continue;
      }
      if (block?.type !== 'tool_result' || !uses.has(block.tool_use_id) || block.is_error) continue;
      const input = uses.get(block.tool_use_id);
      const result = entry.toolUseResult;
      if (typeof result === 'string' && /^error/i.test(result)) continue;
      const said = textOf(block.content);
      let url = result && typeof result === 'object' && typeof result.url === 'string' ? result.url : '';
      if (!url && /^(published|created)\b/i.test(said.trim())) url = (said.match(URL_IN_TEXT) || [''])[0];
      if (!ONLINE_URL.test(url)) continue;
      const title = String((result && typeof result === 'object' && result.title) || input.title || '').trim();
      const prev = found.get(url);
      const at = Date.parse(entry.timestamp) || prev?.at || 0;
      found.set(url, {
        url,
        title: title || prev?.title || titleFromPath(input.file_path) || url.split('/').pop(),
        at: Math.max(at, prev?.at || 0),
      });
    }
  }
  return [...found.values()];
}

// Páginas .html de uma pasta (até dois níveis abaixo), sem os arquivos escondidos.
function htmlFiles(dir) {
  const files = [];
  const walk = (folder, depth) => {
    let entries = [];
    try {
      entries = fs.readdirSync(folder, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const file = path.join(folder, entry.name);
      if (entry.isDirectory() && depth < 2) walk(file, depth + 1);
      else if (entry.isFile() && /\.html?$/i.test(entry.name)) {
        try {
          files.push({ file, name: path.relative(dir, file), at: fs.statSync(file).mtimeMs });
        } catch {}
      }
    }
  };
  walk(dir, 0);
  return files;
}

function readJson(file) {
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

function createArtifactIndex(file) {
  const saved = readJson(file);
  const items = saved && saved.items && typeof saved.items === 'object' ? saved.items : {}; // chave -> artefato
  const parsed = new Map(); // .jsonl -> { key, list }, para não reler a sessão sem mudança

  const save = () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, items }, null, 2));
    fs.renameSync(tmp, file);
  };

  async function onlineIn(sessionFile) {
    let stat;
    try {
      stat = await fs.promises.stat(sessionFile);
    } catch {
      return [];
    }
    const key = `${stat.size}:${stat.mtimeMs}`;
    const hit = parsed.get(sessionFile);
    if (hit?.key === key) return hit.list;
    let list = [];
    try {
      list = parseTranscript(await fs.promises.readFile(sessionFile, 'utf8'));
    } catch {}
    parsed.set(sessionFile, { key, list });
    return list;
  }

  // Junta o que existe agora ao índice. locals: [{ file, name, at, agentId, office }];
  // sessions: [{ file, agentId, office }]. Um local que sumiu sai do índice; um online fica.
  async function refresh({ locals = [], sessions = [] }) {
    let changed = false;
    const put = (key, found) => {
      const prev = items[key];
      if (!prev) {
        if (!found.office) return;
        items[key] = found;
        changed = true;
        return;
      }
      const next = { ...prev, name: found.name || prev.name, at: Math.max(found.at || 0, prev.at || 0) };
      if (!prev.office && found.office) next.office = found.office;
      if (!prev.agentId && found.agentId) next.agentId = found.agentId;
      if (JSON.stringify(next) !== JSON.stringify(prev)) {
        items[key] = next;
        changed = true;
      }
    };
    const seenLocal = new Set();
    for (const l of locals) {
      seenLocal.add(l.file);
      put(l.file, { kind: 'local', file: l.file, name: l.name, at: l.at, agentId: l.agentId || null, office: l.office || null });
    }
    for (const [key, item] of Object.entries(items)) {
      // Uma página aberta com open_page fora da pasta de artefatos fica enquanto existir.
      if (item.kind === 'local' && !seenLocal.has(key) && !(item.opened && fs.existsSync(key))) {
        delete items[key];
        changed = true;
      }
    }
    const lists = await Promise.all(sessions.map((s) => onlineIn(s.file)));
    sessions.forEach((s, i) => {
      for (const o of lists[i]) {
        put(o.url, { kind: 'online', url: o.url, name: o.title, at: o.at, agentId: s.agentId || null, office: s.office || null });
      }
    });
    if (changed) save();
  }

  // Os artefatos de um escritório, os mais novos primeiro.
  const list = (office) =>
    Object.entries(items)
      .filter(([, item]) => item.office === office)
      .map(([key, item]) => ({ key, ...item }))
      .sort((a, b) => (b.at || 0) - (a.at || 0));

  // Troca o escritório e/ou o agente de um artefato.
  function assign(key, { office, agentId } = {}) {
    const item = items[key];
    if (!item) return null;
    if (typeof office === 'string' && office) item.office = office;
    if (typeof agentId === 'string' && agentId) item.agentId = agentId;
    save();
    return { key, ...item };
  }

  // Página que um agente abriu no painel (open_page), mesmo fora da pasta de artefatos.
  function noteOpened({ file: page, name, agentId, office }) {
    if (!page || !office) return;
    const prev = items[page];
    let at = Date.now();
    try {
      at = fs.statSync(page).mtimeMs;
    } catch {}
    items[page] = prev
      ? { ...prev, opened: true, at: Math.max(prev.at || 0, at) }
      : { kind: 'local', file: page, name, at, agentId: agentId || null, office, opened: true };
    save();
  }

  const get = (key) => (items[key] ? { key, ...items[key] } : null);

  return { refresh, list, assign, get, noteOpened };
}

module.exports = { parseTranscript, htmlFiles, createArtifactIndex };
