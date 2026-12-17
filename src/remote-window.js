// A window of the app that lives in a browser on another computer (the Remote extension's desktop
// mode). It runs the same interface (src/renderer, through src/renderer/remote-shim.js) and is one
// more window for the main process: it calls the same channels and gets the same events.
//
// The connection is the Remote extension's: it authenticates the browser, then opens a window here
// with a link ({ send(text, bulk) }) and passes it the texts that come.
//
// Messages from the browser: { i, c, a, u, s }: call number i of channel c with arguments a. u: the
// oldest call still without an answer; s: the last event it got (it can come alone). To the browser: { r: i, v } or
// { r: i, x: error }, and { e: seq, l: [[channel, args], ...] }.
//
// The connection can drop and come back (another network, a computer that slept): the browser sends
// the calls without an answer again, and here nothing runs twice (the answers are kept until it
// says it has them) and the events it missed go again. The terminals are not replayed: the ones on
// screen are drawn again from a snapshot.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { pack, unpack, bytes } = require('./wire');

const FLUSH_MS = 8; // events close together go in one message
const BULK = 48 * 1024; // answers over this size give way to the terminals
const MAX_LOG = 4 * 1024 * 1024; // events kept for a connection that comes back
const GRACE_MS = 10 * 60 * 1000;

// What opens something on this computer, in front of nobody: the browser has its own way.
const LOCAL_ONLY = new Set(['dialog:pickFolder', 'ext:install', 'ext:reveal', 'settings:reveal', 'open:external', 'updates:install', 'window:new', 'ui:load', 'ui:import', 'theme:get']);

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.glb': 'model/gltf-binary', '.wasm': 'application/wasm', '.mp3': 'audio/mpeg',
};
const PACKED = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.woff', '.woff2', '.mp3']); // gzip gains nothing

// ---------- Files of the interface ----------

// The app's own files a browser may read, from the app's folder.
const APP_FILE = /^(?:src\/renderer\/(?!.*\.\.)[\w./-]+|node_modules\/@xterm\/[\w-]+\/(?:lib|css)\/[\w.-]+)$/;

// The window's page as the browser runs it: the Electron bridge comes from scripts, and what the
// policy allows is this same address instead of the app's schemes.
function remotePage(html) {
  return html
    .replace(/(http-equiv="Content-Security-Policy"\s+content=")[^"]*"/, `$1default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' data: blob:; frame-src 'self'; worker-src 'self' blob:"`)
    .replace('<script src="themes.js">', '<link rel="stylesheet" href="remote.css" />\n    <script src="remote-shim.js"></script>\n    <script src="__preload.js"></script>\n    <script src="themes.js">');
}

// readFile(path) -> { type, hash, body: Buffer }. "app/<file>" or "ext/<id>/<file>"; null when there
// is none (or it is not for the browser).
function createFiles({ root, extFile }) {
  const cache = new Map(); // file -> { key, value }

  function build(file, name, kind) {
    const ext = path.extname(name).toLowerCase();
    let body = fs.readFileSync(file);
    if (kind === 'page') body = Buffer.from(remotePage(body.toString('utf8')));
    if (kind === 'preload') body = Buffer.from(`((require, process) => {\n${body}\n})(RemoteShim.require, RemoteShim.process);\n`);
    const gz = !PACKED.has(ext) && body.length > 512;
    return {
      type: TYPES[ext] || 'application/octet-stream',
      hash: crypto.createHash('sha256').update(body).digest('hex').slice(0, 32),
      gz,
      body: gz ? zlib.gzipSync(body) : body,
    };
  }

  return function readFile(name) {
    const [kind, ...rest] = String(name).split('/');
    let file = null;
    let special = null;
    if (kind === 'app') {
      const rel = rest.join('/');
      if (rel === 'src/renderer/__preload.js') [file, special] = [path.join(root, 'src', 'preload.js'), 'preload'];
      else if (APP_FILE.test(rel)) [file, special] = [path.join(root, rel), rel === 'src/renderer/index.html' ? 'page' : null];
    } else if (kind === 'ext') file = extFile(rest[0], rest.slice(1).join('/'));
    if (!file) return null;
    const st = fs.statSync(file, { throwIfNoEntry: false });
    if (!st?.isFile()) return null;
    const key = `${st.size}|${st.mtimeMs}`;
    const hit = cache.get(file);
    if (hit?.key === key) return hit.value;
    const value = build(file, name, special);
    cache.set(file, { key, value });
    return value;
  };
}

// ---------- Folders, for the browser's folder picker ----------

async function listFolder(dir, home) {
  const at = path.resolve(dir ? String(dir) : home);
  try {
    const entries = await fs.promises.readdir(at, { withFileTypes: true });
    const dirs = [];
    for (const e of entries) {
      if (e.name.startsWith('.')) continue;
      if (e.isDirectory() || (e.isSymbolicLink() && (await fs.promises.stat(path.join(at, e.name)).catch(() => null))?.isDirectory())) dirs.push(e.name);
    }
    dirs.sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
    const up = path.dirname(at);
    return { path: at, parent: up === at ? null : up, sep: path.sep, dirs, home };
  } catch (err) {
    return { error: err.code || 'failed', path: at };
  }
}

async function makeFolder(dir, name) {
  const clean = String(name || '').trim();
  if (!clean || clean === '.' || clean === '..' || /[/\\\0]/.test(clean)) return { error: 'badName' };
  const made = path.join(path.resolve(String(dir)), clean);
  try {
    await fs.promises.mkdir(made);
    return { path: made };
  } catch (err) {
    return { error: err.code || 'failed' };
  }
}

// ---------- The windows ----------

// handlers / listeners: the main process's channels (Map name -> fn(e, ...args)).
// open(entry) puts the window in the app's list, reset(entry) is the page loading again, away(entry)
// its connection going (back: false) or coming back, close(entry) the end of it.
// isAttached(agentId, windowId): the terminal is open there. boot(entry): what the page needs
// before its first script. refuses(entry, channel, args): not from a browser. own: this mode's extra channels, name -> fn(entry, ...args).
function createRemoteWindows({ handlers, listeners, open, reset, away, close, isAttached, boot, readFile, own = {}, refuses = () => false, graceMs = GRACE_MS, log = console.warn }) {
  let count = 0;

  function create(link, { ui = {}, allow = [] } = {}) {
    const id = `remote-${++count}`;
    const entry = { id, win: null, ui: { ...ui }, viewing: null, ready: false, restored: false, focused: false, remote: null, allow };
    let closed = false;
    let online = true;
    let choked = false; // the connection is slower than the terminals
    let timer = null;
    let queue = []; // events waiting for the next flush
    let seq = 0;
    let kept = []; // { seq, text }: sent, not confirmed
    let keptSize = 0;
    let lost = false; // too much was missed: the page has to load again
    const stale = new Set(); // agents whose output was skipped: drawn again from a snapshot
    const answers = new Map(); // call -> answer text, or null while it runs
    let graceTimer = null;

    const put = (text, bulk = false) => online && !closed && link.send(text, bulk);

    function flush() {
      clearTimeout(timer);
      timer = null;
      if (closed || !queue.length) return;
      const list = queue;
      queue = [];
      const keep = list.filter(([channel]) => channel !== 'pty:data');
      const n = ++seq;
      if (keep.length) {
        const text = pack({ e: n, l: keep });
        kept.push({ seq: n, text });
        keptSize += text.length;
        if (keptSize > MAX_LOG) {
          lost = true;
          kept = [];
          keptSize = 0;
        }
      }
      put(pack({ e: n, l: list }));
    }

    function event(channel, args) {
      if (closed) return;
      if (channel === 'pty:data') {
        if (!isAttached(args[0], id)) return; // no terminal there: the snapshot will have it
        if (!online || choked) return void stale.add(args[0]);
      }
      queue.push([channel, args]);
      if (!timer) timer = setTimeout(flush, FLUSH_MS);
    }

    // The terminals that lost output: as if they had just started in another window, the page asks
    // for a snapshot.
    function redraw() {
      for (const agentId of stale) if (isAttached(agentId, id)) event('agent:started', [agentId]);
      stale.clear();
    }

    async function run(channel, args) {
      const e = { sender: { id }, remote: true, returnValue: undefined };
      switch (channel) {
        case 'remote:boot':
          queue = [];
          stale.clear();
          reset(entry);
          return boot(entry);
        case 'remote:file': {
          const file = readFile(args[0]);
          if (!file) return null;
          return file.hash === args[1] ? { hash: file.hash } : { hash: file.hash, type: file.type, gz: file.gz, body: bytes(file.body) };
        }
        case 'remote:bye':
          setImmediate(end);
          return null;
      }
      if (Object.hasOwn(own, channel)) return own[channel](entry, ...args);
      if (LOCAL_ONLY.has(channel) || refuses(entry, channel, args)) throw new Error(`${channel} is not available in a remote window`);
      if (handlers.has(channel)) return handlers.get(channel)(e, ...args);
      if (listeners.has(channel)) {
        listeners.get(channel)(e, ...args);
        return null;
      }
      throw new Error(`No handler for ${channel}`);
    }

    // Calls run in the order they come; the answers go as each one is ready.
    function message(text) {
      if (closed) return;
      const m = unpack(text);
      if (!m || typeof m !== 'object') return;
      if (Number.isInteger(m.s)) {
        while (kept.length && kept[0].seq <= m.s) keptSize -= kept.shift().text.length;
      }
      if (Number.isInteger(m.u)) for (const i of answers.keys()) if (i < m.u && answers.get(i) !== null) answers.delete(i);
      if (!Number.isInteger(m.i)) return; // only says what it got
      if (answers.has(m.i)) {
        const done = answers.get(m.i);
        if (done) put(done, done.length > BULK);
        return;
      }
      answers.set(m.i, null);
      const reply = (body) => {
        const out = pack({ r: m.i, ...body });
        answers.set(m.i, out);
        put(out, out.length > BULK && m.c !== 'remote:boot');
      };
      Promise.resolve()
        .then(() => run(String(m.c), Array.isArray(m.a) ? m.a : []))
        .then(
          (v) => {
            // What happened before the answer arrives before it, like in a local window.
            flush();
            reply({ v: v === undefined ? null : v });
          },
          (err) => {
            log('[remote window]', m.c, err.message);
            reply({ x: String(err.message || err) });
          },
        );
    }

    function pressure(high) {
      choked = !!high;
      if (!choked && online) redraw();
    }

    // The connection went: the window stays a while for it to come back.
    function down() {
      if (!online || closed) return;
      flush();
      online = false;
      for (const agentId of attachedHere()) stale.add(agentId);
      away(entry, true);
      clearTimeout(graceTimer);
      graceTimer = setTimeout(end, graceMs);
      graceTimer.unref?.();
    }

    const attachedHere = () => entry.attachedTo?.() || [];

    // seen: the last event the page got. false: too much was missed, it has to load again.
    function resume(nextLink, seen) {
      if (closed || lost) {
        end();
        return false;
      }
      clearTimeout(graceTimer);
      link = nextLink;
      online = true;
      choked = false;
      while (kept.length && kept[0].seq <= seen) keptSize -= kept.shift().text.length;
      for (const k of kept) put(k.text);
      away(entry, false);
      redraw();
      return true;
    }

    function end() {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      clearTimeout(graceTimer);
      queue = [];
      kept = [];
      answers.clear();
      close(entry);
    }

    entry.remote = { event, close: end };
    open(entry);
    return { id, entry, message, pressure, down, resume, close: end, isClosed: () => closed };
  }

  return { create };
}

module.exports = { createRemoteWindows, createFiles, remotePage, listFolder, makeFolder, LOCAL_ONLY };
