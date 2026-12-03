// Skills e plugins dos agentes. Duas partes:
//
// - Biblioteca: skills escritas no app (data/skills/<nome>/SKILL.md). O escritório escolhe as
//   que valem para todos os agentes da pasta e cada agente pode somar outras. O Claude recebe
//   as dele num plugin local montado para a sessão (--plugin-dir); o Codex lê as skills de
//   ~/.codex/skills, então o app copia lá as que algum agente do Codex usa e desliga, por
//   sessão, as que o agente não tem.
// - Instalados: plugins e skills que já estão no Claude Code ou no Codex. Cada um pode ser
//   ligado ou desligado no escritório, e o agente pode mudar isso só para ele. Nada nos
//   arquivos de configuração da pessoa muda: vale só para a sessão (--settings / -c).
const fs = require('fs');
const path = require('path');

const NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
const DESCRIPTION_MAX = 1000;
const BODY_MAX = 50000;
const LIBRARY_MAX = 200;
const TOGGLES_MAX = 300;
const ID = /^(plugin:[\w.-]{1,100}@[\w.-]{1,100}|skill:[\w.:-]{1,100}|codex:[\w.:-]{1,100})$/;

// Nome do plugin local com as skills da biblioteca: no Claude elas viram /office:<nome>.
const PLUGIN_NAME = 'office';
// Pastas que o app cria em ~/.codex/skills (as outras são da pessoa).
const CODEX_PREFIX = 'mini-office-';

const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
};

const readText = (file) => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
};

// ---------- SKILL.md ----------

// Cabeçalho YAML simples (chave: valor numa linha) e o resto do texto.
function parseSkill(text) {
  const out = { name: '', description: '', body: String(text || '') };
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(out.body);
  if (!m) return { ...out, body: out.body.trim() };
  out.body = out.body.slice(m[0].length).trim();
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^(name|description):\s*(.*)$/.exec(line);
    if (!kv) continue;
    let value = kv[2].trim();
    if (value.startsWith('"')) {
      try {
        value = JSON.parse(value);
      } catch {
        value = value.slice(1, -1);
      }
    } else if (value.startsWith("'") && value.endsWith("'")) {
      value = value.slice(1, -1).replace(/''/g, "'");
    }
    out[kv[1]] = String(value);
  }
  return out;
}

// O texto em JSON é uma string YAML válida (aspas duplas).
function formatSkill({ name, description, body }) {
  return `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n---\n\n${body.trim()}\n`;
}

// ---------- Biblioteca ----------

function listLibrary(dir) {
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((n) => NAME.test(n));
  } catch {
    return [];
  }
  const out = [];
  for (const name of names.sort()) {
    const text = readText(path.join(dir, name, 'SKILL.md'));
    if (text === null) continue;
    const skill = parseSkill(text);
    out.push({ name, description: skill.description, body: skill.body });
  }
  return out;
}

const hasSkill = (dir, name) => NAME.test(name) && fs.existsSync(path.join(dir, name, 'SKILL.md'));

// previous: nome antigo, quando a skill está sendo editada (pode ter mudado de nome).
// Devolve { skill } ou { error: 'name' | 'description' | 'exists' | 'full' }.
function saveSkill(dir, { name, description, body, previous }) {
  name = String(name || '').trim().toLowerCase();
  description = String(description || '').replace(/\s+/g, ' ').trim();
  body = String(body || '').trim();
  if (!NAME.test(name)) return { error: 'name' };
  if (!description || description.length > DESCRIPTION_MAX) return { error: 'description' };
  if (body.length > BODY_MAX) body = body.slice(0, BODY_MAX);
  const renaming = previous && previous !== name;
  if ((!previous || renaming) && hasSkill(dir, name)) return { error: 'exists' };
  if (!previous && listLibrary(dir).length >= LIBRARY_MAX) return { error: 'full' };
  const folder = path.join(dir, name);
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, 'SKILL.md');
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, formatSkill({ name, description, body }));
  fs.renameSync(tmp, file);
  if (renaming && NAME.test(previous)) fs.rmSync(path.join(dir, previous), { recursive: true, force: true });
  return { skill: { name, description, body } };
}

function deleteSkill(dir, name) {
  if (!NAME.test(name)) return false;
  const folder = path.join(dir, name);
  if (!fs.existsSync(folder)) return false;
  fs.rmSync(folder, { recursive: true, force: true });
  return true;
}

// ---------- Instalados ----------

// Skills soltas numa pasta: <dir>/<nome>/SKILL.md. Pastas com ponto são do sistema.
function skillsIn(dir, skip) {
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.') || (skip && skip(entry.name))) continue;
    const text = readText(path.join(dir, entry.name, 'SKILL.md'));
    if (text === null) continue;
    const skill = parseSkill(text);
    const name = (skill.name || entry.name).trim();
    if (/^[\w.:-]{1,100}$/.test(name)) out.push({ name, description: skill.description });
  }
  return out;
}

// installed_plugins.json: { version, plugins: { "nome@loja": [{ installPath, ... }] } }
// (na versão 1 cada valor era um objeto só). O formato não é documentado: lê com cuidado.
function pluginsIn(configDir) {
  const data = readJson(path.join(configDir, 'plugins', 'installed_plugins.json'));
  if (!data || typeof data !== 'object') return [];
  const table = data.plugins && typeof data.plugins === 'object' ? data.plugins : data;
  const out = [];
  for (const [id, value] of Object.entries(table)) {
    if (!/^[\w.-]{1,100}@[\w.-]{1,100}$/.test(id)) continue;
    const entry = Array.isArray(value) ? value[0] : value;
    const installPath = entry && typeof entry.installPath === 'string' ? entry.installPath : null;
    const manifest = installPath ? readJson(path.join(installPath, '.claude-plugin', 'plugin.json')) : null;
    out.push({ id, description: typeof manifest?.description === 'string' ? manifest.description : '' });
  }
  return out;
}

// Plugins ligados em algum settings.json (o do perfil e os da pasta).
function enabledPlugins(files) {
  const on = {};
  for (const file of files) Object.assign(on, readJson(file)?.enabledPlugins || {});
  return on;
}

// Tudo que uma sessão nesta pasta pode receber.
// Devolve [{ id, kind: 'plugin'|'skill'|'codex', name, description, scope, on }], onde "on"
// é o estado sem nenhuma mudança do app.
function listInstalled({ cwd, claudeDirs = [], codexHomes = [], home }) {
  const found = new Map();
  const add = (item) => {
    if (!found.has(item.id)) found.set(item.id, item);
  };
  const settingsFiles = [
    ...claudeDirs.map((d) => path.join(d, 'settings.json')),
    ...(cwd ? [path.join(cwd, '.claude', 'settings.json'), path.join(cwd, '.claude', 'settings.local.json')] : []),
  ];
  const on = enabledPlugins(settingsFiles);
  for (const dir of claudeDirs) {
    for (const p of pluginsIn(dir)) {
      add({ id: `plugin:${p.id}`, kind: 'plugin', name: p.id, description: p.description, scope: 'user', on: on[p.id] === true });
    }
  }
  const claudeSkill = (scope) => (s) => add({ id: `skill:${s.name}`, kind: 'skill', name: s.name, description: s.description, scope, on: true });
  if (cwd) skillsIn(path.join(cwd, '.claude', 'skills')).forEach(claudeSkill('project'));
  for (const dir of claudeDirs) skillsIn(path.join(dir, 'skills')).forEach(claudeSkill('user'));

  const codexSkill = (scope) => (s) => add({ id: `codex:${s.name}`, kind: 'codex', name: s.name, description: s.description, scope, on: true });
  const mine = (name) => name.startsWith(CODEX_PREFIX);
  if (cwd) {
    skillsIn(path.join(cwd, '.agents', 'skills')).forEach(codexSkill('project'));
    skillsIn(path.join(cwd, '.codex', 'skills')).forEach(codexSkill('project'));
  }
  for (const dir of codexHomes) skillsIn(path.join(dir, 'skills'), mine).forEach(codexSkill('user'));
  if (home) skillsIn(path.join(home, '.agents', 'skills'), mine).forEach(codexSkill('user'));

  const order = { plugin: 0, skill: 1, codex: 2 };
  return [...found.values()].sort((a, b) => order[a.kind] - order[b.kind] || a.name.localeCompare(b.name));
}

// ---------- Escolhas do escritório e do agente ----------

// { library: [nomes], toggles: { id: true|false } } ou null se não tem nada.
function cleanConfig(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const library = [...new Set((Array.isArray(raw.library) ? raw.library : []).map(String).filter((n) => NAME.test(n)))].slice(0, LIBRARY_MAX);
  const toggles = {};
  for (const [id, value] of Object.entries(raw.toggles && typeof raw.toggles === 'object' ? raw.toggles : {})) {
    if (ID.test(id) && typeof value === 'boolean' && Object.keys(toggles).length < TOGGLES_MAX) toggles[id] = value;
  }
  if (!library.length && !Object.keys(toggles).length) return null;
  return { library, toggles };
}

// O que vale para o agente: as skills da biblioteca dos dois e as escolhas do escritório,
// com as do agente por cima.
function effective(office, agent) {
  const o = cleanConfig(office?.skills) || { library: [], toggles: {} };
  const a = cleanConfig(agent?.skills) || { library: [], toggles: {} };
  return { library: [...new Set([...o.library, ...a.library])], toggles: { ...o.toggles, ...a.toggles } };
}

// Texto que muda quando a sessão precisa reiniciar para pegar a mudança.
const signature = (eff) => JSON.stringify([eff.library, Object.entries(eff.toggles).sort()]);

// ---------- Sessão do Claude ----------

// Monta o plugin local com as skills da biblioteca do agente em outDir e devolve o que vai
// para a sessão: { pluginDir, enabledPlugins, skillOverrides, deny }.
function claudeSession(eff, libraryDir, outDir) {
  fs.rmSync(outDir, { recursive: true, force: true });
  const names = eff.library.filter((n) => hasSkill(libraryDir, n));
  let pluginDir = null;
  if (names.length) {
    fs.mkdirSync(path.join(outDir, '.claude-plugin'), { recursive: true });
    fs.writeFileSync(
      path.join(outDir, '.claude-plugin', 'plugin.json'),
      JSON.stringify({ name: PLUGIN_NAME, description: 'Skills from Mini Office', version: '1.0.0' }, null, 2),
    );
    for (const name of names) {
      fs.mkdirSync(path.join(outDir, 'skills', name), { recursive: true });
      fs.copyFileSync(path.join(libraryDir, name, 'SKILL.md'), path.join(outDir, 'skills', name, 'SKILL.md'));
    }
    pluginDir = outDir;
  }
  const plugins = {};
  const overrides = {};
  const deny = [];
  for (const [id, on] of Object.entries(eff.toggles)) {
    const [kind, ...rest] = id.split(':');
    const name = rest.join(':');
    if (kind === 'plugin') plugins[name] = on;
    if (kind === 'skill') {
      overrides[name] = on ? 'on' : 'off';
      if (!on) deny.push(`Skill(${name})`);
    }
  }
  return { pluginDir, enabledPlugins: plugins, skillOverrides: overrides, deny };
}

// ---------- Codex ----------

// Copia para cada ~/.codex/skills as skills da biblioteca que algum agente do Codex usa
// (mini-office-<nome>) e tira as que ninguém usa mais. Devolve os nomes copiados.
function syncCodex(libraryDir, codexHomes, names) {
  const wanted = [...new Set(names)].filter((n) => hasSkill(libraryDir, n));
  for (const home of codexHomes) {
    const dir = path.join(home, 'skills');
    let current = [];
    try {
      current = fs.readdirSync(dir).filter((n) => n.startsWith(CODEX_PREFIX));
    } catch {
      // ainda sem pasta de skills
    }
    for (const folder of current) {
      if (!wanted.includes(folder.slice(CODEX_PREFIX.length))) fs.rmSync(path.join(dir, folder), { recursive: true, force: true });
    }
    for (const name of wanted) {
      const target = path.join(dir, CODEX_PREFIX + name);
      fs.mkdirSync(target, { recursive: true });
      fs.copyFileSync(path.join(libraryDir, name, 'SKILL.md'), path.join(target, 'SKILL.md'));
    }
  }
  return wanted;
}

// Valor do -c com as skills que o agente do Codex não usa: as da biblioteca que estão em
// ~/.codex/skills por causa de outro agente e as instaladas que foram desligadas.
// Devolve null quando não há nada para mudar.
function codexConfig(eff, synced) {
  const entries = new Map();
  for (const name of synced) if (!eff.library.includes(name)) entries.set(name, false);
  for (const [id, on] of Object.entries(eff.toggles)) if (id.startsWith('codex:')) entries.set(id.slice(6), on);
  if (!entries.size) return null;
  const items = [...entries].map(([name, on]) => `{name=${JSON.stringify(name)},enabled=${on}}`);
  return `skills.config=[${items.join(',')}]`;
}

module.exports = {
  PLUGIN_NAME,
  CODEX_PREFIX,
  parseSkill,
  formatSkill,
  listLibrary,
  saveSkill,
  deleteSkill,
  listInstalled,
  cleanConfig,
  effective,
  signature,
  claudeSession,
  syncCodex,
  codexConfig,
};
