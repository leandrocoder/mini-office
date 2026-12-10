// Notes extension, main process part: a list of notes per office, each one with who wrote it
// (you or an agent).
//
// - The window: list, create, edit, change the owner, delete.
// - MCP tools for the agents: read_notes and edit_notes, limited by the access you pick
//   (only their own notes, their office's, or every office's).
// - The phone: the same list, read and edit.
//
// Data: notes/<hash>.json per office ({ cwd, notes }) in this extension's folder. The first run
// moves the notes the app kept before (ctx.legacy).

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const NOTES_MAX = 100000;
const ACCESS = ['self', 'project', 'all'];
const cleanText = (text) => String(text || '').replace(/\r\n/g, '\n').slice(0, NOTES_MAX).trimEnd();
const fileOf = (cwd) => `${crypto.createHash('sha1').update(cwd).digest('hex').slice(0, 16)}.json`;
const isNote = (n) => n && typeof n === 'object' && typeof n.id === 'string' && typeof n.text === 'string';

function atomicWrite(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeSync(fd, text);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
}

// One file per office: a change rewrites only that office, a broken file doesnt take the others.
function openNotesStore(dir) {
  const notesDir = path.join(dir, 'notes');
  return {
    load() {
      const all = {};
      let names = [];
      try {
        names = fs.readdirSync(notesDir);
      } catch {}
      for (const name of names) {
        const file = path.join(notesDir, name);
        if (name.endsWith('.tmp')) {
          fs.rmSync(file, { force: true });
          continue;
        }
        if (!name.endsWith('.json')) continue;
        try {
          const value = JSON.parse(fs.readFileSync(file, 'utf8'));
          if (typeof value?.cwd !== 'string' || !Array.isArray(value.notes)) throw new Error('unexpected format');
          const list = value.notes.filter(isNote);
          if (list.length) all[value.cwd] = [...(all[value.cwd] || []), ...list];
        } catch (err) {
          console.warn('[notes] unreadable', name, err.message);
          try {
            fs.mkdirSync(path.join(dir, 'corrupt'), { recursive: true });
            fs.renameSync(file, path.join(dir, 'corrupt', `${name}.${Date.now()}`));
          } catch {}
        }
      }
      return all;
    },
    save(cwd, list) {
      const file = path.join(notesDir, fileOf(cwd));
      if (!list.length) return fs.rmSync(file, { force: true });
      atomicWrite(file, JSON.stringify({ cwd, notes: list }, null, 2));
    },
  };
}

function activate(ctx) {
  const store = openNotesStore(ctx.dataDir);

  migrateFromApp();
  const notes = store.load(); // cwd -> [{ id, author ('me' or agent id), authorName, text, createdAt, updatedAt }]

  // The app kept the notes (and the access setting) before this extension existed. Copy them
  // here once; only then the app lets go of its copy.
  function migrateFromApp() {
    if (ctx.storage.get('migrated') || !ctx.legacy) return;
    for (const [cwd, list] of Object.entries(ctx.legacy.notes() || {})) {
      const valid = (Array.isArray(list) ? list : []).filter(isNote);
      if (valid.length) store.save(cwd, valid);
    }
    const access = ctx.legacy.access?.();
    if (ACCESS.includes(access)) ctx.storage.set('access', access);
    ctx.storage.set('migrated', true);
    ctx.legacy.finish();
  }

  const access = () => (ACCESS.includes(ctx.storage.get('access')) ? ctx.storage.get('access') : 'project');
  const officeNotes = (cwd) => notes[cwd] || [];
  const officeName = (cwd) => ctx.offices.get(cwd).name;
  const meName = () => ctx.me().name;

  function newNote(author, authorName, text) {
    const now = new Date().toISOString();
    return { id: crypto.randomUUID().slice(0, 8), author, authorName, text, createdAt: now, updatedAt: now };
  }

  function authorName(note) {
    if (note.author === 'me') return meName() || 'the user';
    return ctx.agents.get(note.author)?.name || note.authorName || 'someone';
  }

  // Offices with notes: the side list keeps them even without agents.
  const withNotes = () => Object.keys(notes).filter((cwd) => notes[cwd].length);

  // Saves the office's list and tells the window and the phone.
  function changed(cwd) {
    if (!notes[cwd]?.length) delete notes[cwd];
    store.save(cwd, officeNotes(cwd));
    ctx.send('changed', { cwd, notes: officeNotes(cwd), offices: withNotes() });
    ctx.remote.broadcast('notes', { cwd });
  }

  function create(cwd, author, name, text) {
    const note = newNote(author, name, cleanText(text));
    (notes[cwd] ||= []).unshift(note);
    changed(cwd);
    return note;
  }

  function setText(cwd, note, text) {
    const next = cleanText(text);
    if (!next.trim()) {
      notes[cwd] = officeNotes(cwd).filter((n) => n !== note);
      changed(cwd);
      return null;
    }
    note.text = next;
    note.updatedAt = new Date().toISOString();
    changed(cwd);
    return note;
  }

  // ---------- Window ----------

  ctx.handle('state', () => ({ notes, access: access() }));
  ctx.handle('create', (cwd, text) => (cwd ? create(String(cwd), 'me', meName(), text) : null));
  ctx.handle('update', (cwd, id, text) => {
    const note = officeNotes(cwd).find((n) => n.id === id);
    if (!note) return null;
    // An empty note stays while you write in it; the window deletes it when you leave it empty.
    note.text = cleanText(text);
    note.updatedAt = new Date().toISOString();
    changed(cwd);
    return note;
  });
  // Who the note belongs to: you ('me') or an agent that exists.
  ctx.handle('setAuthor', (cwd, id, author) => {
    const note = officeNotes(cwd).find((n) => n.id === id);
    if (!note) return null;
    author = String(author || '');
    if (author === 'me') note.authorName = meName();
    else {
      const agent = ctx.agents.get(author);
      if (!agent) return null;
      note.authorName = agent.name;
    }
    note.author = author;
    changed(cwd);
    return note;
  });
  ctx.handle('delete', (cwd, id) => {
    if (!notes[cwd]) return;
    notes[cwd] = notes[cwd].filter((n) => n.id !== id);
    changed(cwd);
  });
  ctx.handle('setAccess', (value) => {
    if (ACCESS.includes(value)) ctx.storage.set('access', value);
    return access();
  });

  // The office's folder moved: its notes go with it.
  ctx.on('officeRelinked', (from, to) => {
    if (!notes[from]) return;
    notes[to] = [...officeNotes(to), ...notes[from]];
    delete notes[from];
    store.save(from, []);
    changed(to);
  });

  // ---------- MCP tools for the agents ----------

  // What an agent can do with the current access, in words for it.
  const rules = () =>
    ({
      self: 'You can read and edit only the notes you wrote, in your own office.',
      project: 'You can read and edit all notes of your own office.',
      all: 'You can read and edit the notes of any office.',
    })[access()];

  const denied = (what) => new Error(`You are not allowed to access ${what}. ${rules()} The user can change this in the Notes screen. Tell the user.`);

  const knownOffices = () => new Set([...ctx.offices.list().map((o) => o.cwd), ...Object.keys(notes)]);

  // The office the agent asked for, if it may reach it.
  function officeFor(caller, folder) {
    let cwd = caller.cwd;
    if (folder !== undefined && folder !== '') {
      const home = require('os').homedir();
      cwd = String(folder).trim().replace(/^~(?=$|\/)/, home).replace(/\/+$/, '') || '/';
    }
    if (!knownOffices().has(cwd)) throw new Error(`No office with folder "${folder}". Use the exact "folder" of an agent from list_agents.`);
    if (cwd !== caller.cwd && access() !== 'all') throw denied(`the notes of the ${officeName(cwd)} office`);
    return cwd;
  }

  const canTouch = (caller, note) => access() !== 'self' || note.author === caller.id;

  function findNote(cwd, id) {
    const note = officeNotes(cwd).find((n) => n.id === String(id || '').trim());
    if (!note) throw new Error(`No note with id "${id}" in the ${officeName(cwd)} office. Use read_notes to get the ids.`);
    return note;
  }

  const block = (note) =>
    `--- note ${note.id} by ${authorName(note)}${note.author === 'me' ? ' (the user)' : ''}, updated ${note.updatedAt.slice(0, 16).replace('T', ' ')} ---\n${note.text}`;

  function schema(edit) {
    return {
      type: 'object',
      properties: {
        note_id: { type: 'string', description: edit ? 'The note to change, from read_notes. Leave it out to create a new note.' : 'Read only this note.' },
        folder: { type: 'string', description: 'The exact office folder (the "folder" field of list_agents). Leave it out for your own office.' },
        ...(edit
          ? {
              text: { type: 'string', description: 'The text, in Markdown. The first line works as the title.' },
              mode: { type: 'string', enum: ['replace', 'append'], description: 'Only with note_id. Default "replace".' },
            }
          : {}),
      },
      required: edit ? ['text'] : [],
      additionalProperties: false,
    };
  }

  ctx.mcp.tool({
    name: 'read_notes',
    description:
      'Read the notes of your office in Mini Office. Each office has a list of notes, each one written by someone (you, another agent or the user). With no arguments it returns all notes of your office with their ids and authors. Pass note_id to read only one, or folder to read another office (if the user allows it in the settings).',
    inputSchema: schema(false),
    run: (caller, { note_id, folder } = {}) => {
      const cwd = officeFor(caller, folder);
      if (note_id) {
        const note = findNote(cwd, note_id);
        if (!canTouch(caller, note)) throw denied(`the notes of ${authorName(note)}`);
        return `${block(note)}\n\n(${rules()})`;
      }
      const list = officeNotes(cwd).filter((n) => canTouch(caller, n));
      if (!list.length) return `The ${officeName(cwd)} office has no notes you can read yet.\n\n(${rules()})`;
      // Many big notes: the whole text up to a limit, the rest only with the first line.
      let room = 60000;
      const parts = list.map((n) => {
        if (n.text.length <= room) {
          room -= n.text.length;
          return block(n);
        }
        return `--- note ${n.id} by ${authorName(n)} (too long to show here, pass note_id to read it) ---\n${n.text.split('\n')[0].slice(0, 200)}`;
      });
      return `Notes of the ${officeName(cwd)} office (${list.length}):\n\n${parts.join('\n\n')}\n\n(${rules()})`;
    },
  });

  ctx.mcp.tool({
    name: 'edit_notes',
    description:
      'Write notes in your office in Mini Office. Without note_id it creates a new note, with you as the author (the first line works as the title). With note_id (from read_notes) it changes that note: mode "append" adds to the end without touching the rest, "replace" writes the whole text, and an empty text with "replace" deletes the note. Prefer a new note for a new subject. Only change notes written by someone else, or notes of another office (passing its exact folder), when the user clearly asked for it. What you can edit depends on the user\'s settings: if it is not allowed, the call fails and you should tell the user.',
    inputSchema: schema(true),
    run: (caller, { text, mode = 'replace', note_id, folder }) => {
      if (typeof text !== 'string') throw new Error('Pass the text.');
      if (mode !== 'replace' && mode !== 'append') throw new Error('mode must be "replace" or "append".');
      const cwd = officeFor(caller, folder);
      if (!note_id) {
        if (!cleanText(text).trim()) throw new Error('The new note is empty. Pass some text.');
        const note = create(cwd, caller.id, caller.name, text);
        return `Created note ${note.id} in the ${officeName(cwd)} office (${note.text.length} characters).`;
      }
      const note = findNote(cwd, note_id);
      if (!canTouch(caller, note)) throw denied(`the notes of ${authorName(note)}`);
      const next = mode === 'append' ? [note.text.trimEnd(), text.trim()].filter(Boolean).join('\n\n') : text;
      const saved = setText(cwd, note, next);
      return saved ? `Saved note ${note.id} (${saved.text.length} characters).` : `Deleted note ${note.id}.`;
    },
  });

  // ---------- Phone ----------

  ctx.remote.handle('notes', (cwd, known) => {
    if (!known && !notes[cwd]) return null;
    return { cwd, notes: officeNotes(cwd).map((n) => ({ ...n, authorName: authorName(n) })) };
  });
  // Without id it creates a note of yours; with id it changes the text (empty text deletes it).
  ctx.remote.handle('setNote', (cwd, id, rawText, known) => {
    if (!known && !notes[cwd]) return null;
    const text = cleanText(rawText);
    if (!id) {
      if (!text.trim()) return { ok: true };
      return { ok: true, id: create(cwd, 'me', meName(), text).id };
    }
    const note = officeNotes(cwd).find((n) => n.id === id);
    if (!note) return null;
    setText(cwd, note, text);
    return { ok: true, id: note.id };
  });
}

module.exports = { activate, cleanText };
