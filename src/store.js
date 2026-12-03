// Guarda os dados em arquivos pequenos, para uma alteração só regravar o que mudou
// e um arquivo com problema não levar os outros junto.
//
// <data>/
//   app.json                    me, officeOrder, agentOrder
//   agents/<id>.json            um agente
//   offices/<hash>/office.json  nome, descrição e notas do escritório
//   offices/<hash>/board.json   cards do quadro (sem o texto longo)
//   corrupt/                    arquivos que não deu para ler
//   task-details/<cardId>.md    texto longo de um card
//
// <data> é a pasta de dados do app (ver data-dir.js), que guarda também os ajustes e o resto.
// O app.json marca que os dados já estão nesse formato: sem ele, vem do agents.json antigo.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const STORE_VERSION = 1;

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const toJson = (v) => JSON.stringify(v, null, 2);
const officeDir = (cwd) => `offices/${crypto.createHash('sha1').update(cwd).digest('hex').slice(0, 16)}`;
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');

const VALID = {
  app: isObject,
  agent: (v) => isObject(v) && typeof v.id === 'string' && typeof v.cwd === 'string',
  office: (v) => isObject(v) && typeof v.cwd === 'string',
  board: (v) =>
    isObject(v) && typeof v.cwd === 'string' && Array.isArray(v.cards) && v.cards.every((c) => isObject(c) && typeof c.id === 'string'),
};

function atomicWrite(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeSync(fd, text);
    fs.fsyncSync(fd); // sem isto o rename pode sobreviver a uma queda de energia e o conteúdo não
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
}

// app.json por último: um agente novo sem lugar na ordem ainda aparece; o contrário, não.
function toChunks({ agents, offices, officeOrder, boards, me, notes }) {
  const files = new Map();
  for (const agent of agents) files.set(`agents/${encodeURIComponent(agent.id)}.json`, toJson(agent));
  for (const cwd of new Set([...Object.keys(offices), ...Object.keys(notes)])) {
    files.set(`${officeDir(cwd)}/office.json`, toJson({ cwd, office: offices[cwd], notes: notes[cwd] }));
  }
  for (const [cwd, cards] of Object.entries(boards)) {
    if (cards.length) files.set(`${officeDir(cwd)}/board.json`, toJson({ cwd, cards }));
  }
  files.set('app.json', toJson({ version: STORE_VERSION, me, officeOrder, agentOrder: agents.map((a) => a.id) }));
  return files;
}

function readTree(root) {
  const problems = [];
  const written = new Map(); // caminho relativo -> texto que está no disco
  const blocked = new Set(); // ilegível e não deu para mover: nunca escrever por cima

  const readChunk = (rel, isValid) => {
    const file = path.join(root, rel);
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') return null;
      problems.push({ file: rel, reason: err.message });
      blocked.add(rel);
      return null;
    }
    try {
      const value = JSON.parse(text);
      if (!isValid(value)) throw new Error('unexpected format');
      written.set(rel, text);
      return value;
    } catch (err) {
      problems.push({ file: rel, reason: err.message });
      try {
        const corrupt = path.join(root, 'corrupt');
        fs.mkdirSync(corrupt, { recursive: true });
        fs.renameSync(file, path.join(corrupt, `${rel.replace(/\//g, '__')}.${stamp()}`));
      } catch {
        blocked.add(rel);
      }
      return null;
    }
  };

  const entries = (rel) => {
    try {
      return fs.readdirSync(path.join(root, rel));
    } catch {
      return [];
    }
  };
  const removeLeftovers = (rel) => {
    for (const name of entries(rel)) if (name.endsWith('.tmp')) fs.rmSync(path.join(root, rel, name), { force: true });
  };

  removeLeftovers('.');
  removeLeftovers('agents');
  const app = readChunk('app.json', VALID.app) || {};
  const loaded = [];
  for (const name of entries('agents')) {
    if (!name.endsWith('.json')) continue;
    const agent = readChunk(`agents/${name}`, VALID.agent);
    if (agent) loaded.push(agent);
  }
  const position = new Map((app.agentOrder || []).map((id, i) => [id, i]));
  const rank = (a) => position.get(a.id) ?? Infinity;
  const agents = loaded.sort((a, b) => rank(a) - rank(b) || String(a.createdAt).localeCompare(String(b.createdAt)));

  const offices = {};
  const notes = {};
  const boards = {};
  for (const name of entries('offices')) {
    const dir = `offices/${name}`;
    // O Finder deixa um .DS_Store aqui; só pastas são escritórios.
    if (!fs.statSync(path.join(root, dir), { throwIfNoEntry: false })?.isDirectory()) continue;
    removeLeftovers(dir);
    const office = readChunk(`${dir}/office.json`, VALID.office);
    if (office?.office) offices[office.cwd] = office.office;
    if (office && office.notes !== undefined) notes[office.cwd] = office.notes;
    const board = readChunk(`${dir}/board.json`, VALID.board);
    if (board) boards[board.cwd] = board.cards;
  }

  return {
    data: { agents, offices, officeOrder: app.officeOrder || [], boards, me: app.me || {}, notes },
    problems,
    written,
    blocked,
  };
}

// Salvar vários arquivos não é atômico. Depois de uma queda, um card pode aparecer em dois
// quadros ou apontar para um agente que não existe mais: nenhum dado se perde, só volta ao To-do.
function repairBoards({ agents, boards }) {
  const seen = new Set();
  for (const [cwd, cards] of Object.entries(boards)) {
    boards[cwd] = cards.filter((card) => {
      if (seen.has(card.id)) return false;
      seen.add(card.id);
      const known =
        card.column === 'todo' ||
        card.column === 'done' ||
        card.column === 'me' ||
        agents.some((a) => a.id === card.column && a.cwd === cwd);
      if (!known) {
        card.column = 'todo';
        delete card.startedAt;
      }
      return true;
    });
    if (!boards[cwd].length) delete boards[cwd];
  }
}

// Mesma forma para comparar o agents.json com o que foi lido de volta.
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!isObject(value)) return value;
  const out = {};
  for (const key of Object.keys(value).sort()) if (value[key] !== undefined) out[key] = canonical(value[key]);
  return out;
}

function legacyData(raw) {
  const boards = {};
  for (const [cwd, cards] of Object.entries(raw.boards || {})) if (cards.length) boards[cwd] = cards;
  return {
    agents: raw.agents || [],
    offices: raw.offices || {},
    officeOrder: raw.officeOrder || [],
    boards,
    me: raw.me || {},
    notes: raw.notes || {},
  };
}

function keepLegacyFile(legacyFile, suffix) {
  let target = `${legacyFile}.${suffix}`;
  if (fs.existsSync(target)) target += `-${stamp()}`;
  fs.renameSync(legacyFile, target);
}

// Monta tudo numa pasta temporária, relê, compara e só então ativa. Até o rename final o
// agents.json continua sendo a fonte dos dados.
function migrate(root, legacyFile, problems) {
  let text;
  try {
    text = fs.readFileSync(legacyFile, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return;
    throw err;
  }
  let raw;
  try {
    raw = JSON.parse(text);
    if (!isObject(raw)) throw new Error('unexpected format');
  } catch (err) {
    keepLegacyFile(legacyFile, 'corrupt');
    problems.push({ file: path.basename(legacyFile), reason: err.message });
    return;
  }
  const source = legacyData(raw);
  const tmp = `${root}.migrating`;
  fs.rmSync(tmp, { recursive: true, force: true });
  for (const [rel, chunk] of toChunks(source)) atomicWrite(path.join(tmp, rel), chunk);
  const check = readTree(tmp);
  if (check.problems.length) throw new Error(`migration: ${check.problems[0].file}: ${check.problems[0].reason}`);
  if (JSON.stringify(canonical(check.data)) !== JSON.stringify(canonical(source))) throw new Error('migration: data does not match');
  // app.json por último: até ele chegar, a próxima abertura refaz a migração.
  const names = fs.readdirSync(tmp).sort((a, b) => (a === 'app.json') - (b === 'app.json'));
  for (const name of names) {
    fs.rmSync(path.join(root, name), { recursive: true, force: true });
    fs.renameSync(path.join(tmp, name), path.join(root, name));
  }
  fs.rmSync(tmp, { recursive: true, force: true });
  keepLegacyFile(legacyFile, 'v1.bak');
}

function openStore(root) {
  const detailsDir = path.join(root, 'task-details');
  const legacyFile = path.join(root, 'agents.json');
  const activated = () => fs.existsSync(path.join(root, 'app.json'));
  const detailsFile = (cardId) => path.join(detailsDir, `${encodeURIComponent(cardId)}.md`);
  const problems = [];
  let legacyMode = false;

  fs.mkdirSync(root, { recursive: true });
  if (!activated()) {
    try {
      migrate(root, legacyFile, problems);
    } catch (err) {
      // Continua no arquivo antigo e tenta de novo na próxima abertura.
      console.error('mini-office: migration failed', err);
      legacyMode = true;
    }
  } else if (fs.existsSync(legacyFile)) {
    keepLegacyFile(legacyFile, 'v1.bak'); // queda logo depois de ativar a pasta nova
  }

  let data;
  let written = new Map();
  let blocked = new Set();
  if (legacyMode) {
    data = legacyData(JSON.parse(fs.readFileSync(legacyFile, 'utf8')));
  } else {
    const tree = readTree(root);
    ({ data, written, blocked } = tree);
    problems.push(...tree.problems);
  }
  repairBoards(data);

  function save(next) {
    if (legacyMode) {
      atomicWrite(legacyFile, toJson(next));
      return;
    }
    const files = toChunks(next);
    for (const [rel, text] of files) {
      if (written.get(rel) === text || blocked.has(rel)) continue;
      atomicWrite(path.join(root, rel), text);
      written.set(rel, text);
    }
    for (const rel of [...written.keys()]) {
      if (files.has(rel)) continue;
      const file = path.join(root, rel);
      fs.rmSync(file, { force: true });
      written.delete(rel);
      try {
        fs.rmdirSync(path.dirname(file)); // só sai se ficou vazia
      } catch {
        // ainda tem outro arquivo nela
      }
    }
  }

  return {
    data,
    problems,
    root,
    save,
    readDetails(cardId) {
      try {
        return fs.readFileSync(detailsFile(cardId), 'utf8');
      } catch (err) {
        if (err.code === 'ENOENT') return '';
        throw err;
      }
    },
    writeDetails(cardId, text) {
      if (text) atomicWrite(detailsFile(cardId), text);
      else fs.rmSync(detailsFile(cardId), { force: true });
    },
  };
}

module.exports = { openStore };
