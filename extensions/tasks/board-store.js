// Task boards on disk, one file per office, so a change only rewrites that office and a broken
// file doesnt take the others with it:
//
// <dataDir>/
//   boards/<hash>.json      { cwd, cards } of one office (hash of the folder)
//   details/<cardId>.md     long text of a card
//   corrupt/                files that could not be read, kept for a look
//
// The long text is written before the board, so a crash in the middle leaves an unused file,
// never a card without its text.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const boardFile = (cwd) => `${crypto.createHash('sha1').update(cwd).digest('hex').slice(0, 16)}.json`;
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');
const validBoard = (v) =>
  isObject(v) && typeof v.cwd === 'string' && Array.isArray(v.cards) && v.cards.every((c) => isObject(c) && typeof c.id === 'string');

function atomicWrite(file, text, mode) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  const fd = fs.openSync(tmp, 'w', mode);
  try {
    fs.writeSync(fd, text);
    fs.fsyncSync(fd); // without it the rename can survive a power cut and the content not
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
}

// Saving several files is not atomic. After a crash a card can be on two boards or point to an
// agent that is gone: nothing is lost, it only goes back to To do.
// isAgentOf(cwd, id): the agent is in that office.
function repairBoards(boards, isAgentOf) {
  const seen = new Set();
  for (const [cwd, cards] of Object.entries(boards)) {
    boards[cwd] = cards.filter((card) => {
      if (seen.has(card.id)) return false;
      seen.add(card.id);
      const known = card.column === 'todo' || card.column === 'done' || card.column === 'me' || isAgentOf(cwd, card.column);
      if (!known) {
        card.column = 'todo';
        delete card.startedAt;
      }
      return true;
    });
    if (!boards[cwd].length) delete boards[cwd];
  }
  return boards;
}

function openBoardStore(dir) {
  const boardsDir = path.join(dir, 'boards');
  const detailsDir = path.join(dir, 'details');
  const detailsFile = (cardId) => path.join(detailsDir, `${encodeURIComponent(cardId)}.md`);
  const written = new Map(); // file name -> text on disk
  const problems = [];

  function load() {
    const boards = {};
    let names = [];
    try {
      names = fs.readdirSync(boardsDir);
    } catch {}
    for (const name of names) {
      const file = path.join(boardsDir, name);
      if (name.endsWith('.tmp')) {
        fs.rmSync(file, { force: true });
        continue;
      }
      if (!name.endsWith('.json')) continue;
      let text;
      try {
        text = fs.readFileSync(file, 'utf8');
        const value = JSON.parse(text);
        if (!validBoard(value)) throw new Error('unexpected format');
        boards[value.cwd] = [...(boards[value.cwd] || []), ...value.cards];
        written.set(name, text);
      } catch (err) {
        problems.push({ file: `boards/${name}`, reason: err.message });
        try {
          fs.mkdirSync(path.join(dir, 'corrupt'), { recursive: true });
          fs.renameSync(file, path.join(dir, 'corrupt', `${name}.${stamp()}`));
        } catch {}
      }
    }
    return boards;
  }

  // Writes the office's board; an empty one removes the file.
  function save(cwd, cards) {
    const name = boardFile(cwd);
    if (!cards.length) {
      fs.rmSync(path.join(boardsDir, name), { force: true });
      written.delete(name);
      return;
    }
    const text = JSON.stringify({ cwd, cards }, null, 2);
    if (written.get(name) === text) return;
    atomicWrite(path.join(boardsDir, name), text);
    written.set(name, text);
  }

  return {
    dir,
    problems,
    load,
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

module.exports = { openBoardStore, repairBoards, atomicWrite };
