// Extensions: folders with an extension.json that add features to the app without rebuilding it.
//
// <dir>/
//   extension.json   { id, name, version, description, main?, renderer?, style?, phone?, phoneStyle?, bar? }
//                    bar: where its icons go in the window, 'activity' (the bar on the left, the
//                    default) or 'top' (the top bar). The user can change it (setBar).
//   main.js          runs in the main process: module.exports = { activate(ctx), deactivate?() }
//   renderer.js      runs in the window (loaded from mo-ext://<id>/renderer.js)
//   style.css        loaded in the window next to renderer.js
//   phone.js         the extension's screen on the phone (sent to it, see phoneFiles)
//   phone.css        loaded on the phone next to phone.js
//   locales/<lang>.json  texts for ctx.t / ext.t (en is the fallback)
//   package.json     optional, npm "dependencies" for main.js (installed by prepare(), see
//                    extension-deps.js)
//
// The app reads <data>/extensions/<id> (installed ones; the official ones come from their repo,
// see extension-sources.js). bundledDir is optional (tests): read only, can only be turned off,
// and an installed extension with the same id wins.
//
// Extensions can call each other: ctx.expose(name, fn) and ctx.extensions.call(id, name, ...args).
//
// No Electron here, so it can be tested. main.js gives the host the services (ctx) that
// extensions get on top of the basics made here.
const fs = require('fs');
const path = require('path');

const MANIFEST = 'extension.json';
const ID_RE = /^[a-z0-9][a-z0-9-]{0,40}$/;
const FALLBACK_LANG = 'en';
const PLACE_RE = /^[a-zA-Z]{1,30}$/;
const README_MAX = 200000;
const ICON_FILE_RE = /\.(svg|png|jpe?g|gif|webp)$/i;
// Where an extension's icons go in the window: the activity bar on the left or the top bar.
const BARS = ['activity', 'top'];
const DEFAULT_BAR = 'activity';

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const inside = (file, dir) => file === dir || file.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

// A text that may come per language: "Workflows" or { "en": "...", "pt-BR": "..." }.
function localized(value, lang) {
  if (typeof value === 'string') return value;
  if (!isObject(value)) return '';
  return value[lang] || value[lang?.split('-')[0]] || value[FALLBACK_LANG] || Object.values(value).find((v) => typeof v === 'string') || '';
}

// Checks the manifest. Returns { manifest } or { error }.
function readManifest(dir) {
  let raw;
  try {
    raw = readJson(path.join(dir, MANIFEST));
  } catch (err) {
    return { error: err.code === 'ENOENT' ? 'noManifest' : 'badManifest' };
  }
  if (!isObject(raw) || typeof raw.id !== 'string' || !ID_RE.test(raw.id)) return { error: 'badId' };
  const manifest = {
    id: raw.id,
    name: typeof raw.name === 'string' || isObject(raw.name) ? raw.name : raw.id,
    description: typeof raw.description === 'string' || isObject(raw.description) ? raw.description : '',
    version: typeof raw.version === 'string' ? raw.version.slice(0, 40) : '0.0.0',
    author: typeof raw.author === 'string' ? raw.author.slice(0, 80) : '',
  };
  for (const key of ['main', 'renderer', 'style', 'phone', 'phoneStyle']) {
    if (raw[key] === undefined) continue;
    if (typeof raw[key] !== 'string') return { error: 'badManifest' };
    const file = path.resolve(dir, raw[key]);
    if (!inside(file, path.resolve(dir)) || !fs.existsSync(file)) return { error: 'missingFile', detail: raw[key] };
    manifest[key] = path.relative(path.resolve(dir), file).split(path.sep).join('/');
  }
  // icon: an image in the folder (svg, png...) or a short text such as an emoji.
  if (typeof raw.icon === 'string' && raw.icon.trim()) {
    const icon = raw.icon.trim();
    if (ICON_FILE_RE.test(icon)) {
      const file = path.resolve(dir, icon);
      if (!inside(file, path.resolve(dir)) || !fs.existsSync(file)) return { error: 'missingFile', detail: icon };
      manifest.iconFile = path.relative(path.resolve(dir), file).split(path.sep).join('/');
    } else manifest.icon = [...icon].slice(0, 4).join('');
  }
  if (raw.bar !== undefined) {
    if (!BARS.includes(raw.bar)) return { error: 'badManifest' };
    manifest.bar = raw.bar;
  }
  return { manifest };
}

function readCatalogs(dir) {
  const catalogs = {};
  const localesDir = path.join(dir, 'locales');
  let files = [];
  try {
    files = fs.readdirSync(localesDir);
  } catch {
    return catalogs;
  }
  for (const file of files) {
    if (!file.endsWith('.json')) continue;
    try {
      const data = readJson(path.join(localesDir, file));
      if (isObject(data)) catalogs[path.basename(file, '.json')] = data;
    } catch (err) {
      console.warn(`[extensions] ${dir}/locales/${file}:`, err.message);
    }
  }
  return catalogs;
}

const format = (text, vars) => (vars ? String(text).replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined ? String(vars[k]) : m)) : text);

// Small JSON store for one extension: <data>/extension-data/<id>/storage.json.
function createStorage(file) {
  let data = null;
  const load = () => {
    if (data) return data;
    try {
      data = readJson(file);
      if (!isObject(data)) data = {};
    } catch {
      data = {};
    }
    return data;
  };
  return {
    get: (key, fallback = null) => (Object.hasOwn(load(), key) ? structuredClone(load()[key]) : fallback),
    set(key, value) {
      const all = load();
      if (value === undefined || value === null) delete all[key];
      else all[key] = structuredClone(value);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(all, null, 2));
      fs.renameSync(tmp, file);
    },
    keys: () => Object.keys(load()),
  };
}

// bundledDir: extensions that come with the app. userDir: installed ones.
// stateFile: which are turned off. storageDir: each extension's data.
// services(ext) -> extra ctx fields from the app. lang() -> current language.
// onChange() -> the list changed (to tell the window).
// prepare(dir) -> null or { error, detail }: runs before an extension's main.js starts (the app
// installs its npm packages there).
function createExtensionHost({ bundledDir, userDir, stateFile, storageDir, services = () => ({}), lang = () => FALLBACK_LANG, onChange = () => {}, prepare = async () => null }) {
  const loaded = new Map(); // id -> { dir, builtIn, manifest, catalogs, active, error, handlers, disposers, module, rev }
  let revs = 0; // each (re)load gets a new number: the window loads its part again when it changes
  // disabled: ids turned off. options: { [id]: { [place]: false, bar?, projects? } }, places where an extension
  // was hidden in Settings (view, panel, palette, agentBar, buttons). A place not listed is shown. bar: the
  // bar its icons go on, when the user picked another one than its manifest's. projects: the office
  // folders it is available in (not there: all of them).
  let state = { disabled: [], options: {} };
  try {
    const raw = readJson(stateFile);
    if (Array.isArray(raw?.disabled)) state.disabled = raw.disabled.filter((id) => typeof id === 'string');
    if (isObject(raw?.options)) state.options = raw.options;
  } catch {}

  const saveState = () => {
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    fs.writeFileSync(stateFile, JSON.stringify(state, null, 2));
  };
  const isEnabled = (id) => !state.disabled.includes(id);

  function scan(dir, builtIn) {
    const found = [];
    let names = [];
    try {
      names = fs.readdirSync(dir);
    } catch {
      return found;
    }
    for (const name of names) {
      const extDir = path.join(dir, name);
      try {
        if (!fs.statSync(extDir).isDirectory()) continue;
      } catch {
        continue;
      }
      const { manifest, error, detail } = readManifest(extDir);
      found.push({ dir: extDir, builtIn, manifest, error, detail, folder: name });
    }
    return found;
  }

  // Reads both folders again. Installed ones replace bundled ones with the same id.
  function discover() {
    const all = new Map();
    for (const entry of [...scan(bundledDir, true), ...scan(userDir, false)]) {
      const id = entry.manifest?.id || `invalid:${entry.builtIn ? 'b' : 'u'}:${entry.folder}`;
      const prev = all.get(id);
      all.set(id, { ...entry, id, overrides: prev?.builtIn && !entry.builtIn });
    }
    return all;
  }

  function t(ext, key, vars) {
    const l = lang();
    const text = ext.catalogs[l]?.[key] ?? ext.catalogs[l.split('-')[0]]?.[key] ?? ext.catalogs[FALLBACK_LANG]?.[key] ?? key;
    return format(text, vars);
  }

  // require.cache keys are real paths (a symlinked folder, or /var -> /private/var on Mac).
  function purgeRequireCache(dir) {
    const dirs = [path.resolve(dir)];
    try {
      dirs.push(fs.realpathSync(dir));
    } catch {}
    for (const file of Object.keys(require.cache)) if (dirs.some((d) => inside(file, d))) delete require.cache[file];
  }

  // A function another extension exposed with ctx.expose (only while it runs).
  function exposed(id, name) {
    const target = loaded.get(id);
    return (target?.active && target.exposed?.get(String(name))) || null;
  }

  async function callExposed(id, name, args) {
    const fn = exposed(id, name);
    if (!fn) {
      const err = new Error(`extension ${id} is not running or does not expose "${name}"`);
      err.code = 'unavailable';
      throw err;
    }
    return fn(...(Array.isArray(args) ? args : []));
  }

  async function activate(ext) {
    ext.handlers = new Map();
    ext.exposed = new Map();
    ext.disposers = [];
    ext.listeners = {};
    ext.error = null;
    ext.active = true; // the window part can load even without a main.js
    if (!ext.manifest.main) return;
    const ctx = {
      id: ext.id,
      dir: ext.dir,
      dataDir: path.join(storageDir, ext.id),
      storage: createStorage(path.join(storageDir, ext.id, 'storage.json')),
      t: (key, vars) => t(ext, key, vars),
      lang,
      handle: (channel, fn) => ext.handlers.set(String(channel), fn),
      onDispose: (fn) => ext.disposers.push(fn),
      on: (event, fn) => (ext.listeners[event] ||= []).push(fn),
      // Functions for other extensions, and calling theirs. call() rejects (err.code
      // 'unavailable') when the other one is not installed, turned off or does not expose it.
      expose: (name, fn) => ext.exposed.set(String(name), fn),
      extensions: {
        call: (id, name, ...args) => callExposed(String(id), name, args),
        has: (id, name) => (name === undefined ? !!loaded.get(String(id))?.active : !!exposed(String(id), name)),
      },
      log: (...args) => console.log(`[ext:${ext.id}]`, ...args),
      ...services(ext),
    };
    try {
      const ready = await prepare(ext.dir);
      if (ready?.error) {
        const err = new Error(`${ready.error === 'noNpm' ? 'npm is not installed, so its packages could not install' : 'npm install failed'}${ready.detail ? `:\n${ready.detail}` : ''}`);
        err.stack = err.message; // the store shows this text: no stack for it
        throw err;
      }
      purgeRequireCache(ext.dir);
      ext.module = require(path.join(ext.dir, ext.manifest.main));
      await ext.module?.activate?.(ctx);
    } catch (err) {
      console.warn(`[extensions] ${ext.id} failed to start:`, err);
      ext.error = String(err?.stack || err?.message || err).slice(0, 2000);
      await deactivate(ext);
      ext.active = false;
    }
  }

  async function deactivate(ext) {
    for (const fn of (ext.disposers || []).reverse()) {
      try {
        await fn();
      } catch (err) {
        console.warn(`[extensions] ${ext.id} dispose:`, err);
      }
    }
    try {
      await ext.module?.deactivate?.();
    } catch (err) {
      console.warn(`[extensions] ${ext.id} deactivate:`, err);
    }
    ext.disposers = [];
    ext.handlers = new Map();
    ext.exposed = new Map();
    ext.listeners = {};
    ext.module = null;
    ext.active = false;
    purgeRequireCache(ext.dir);
  }

  // Reads the folders and starts everything that is on. Called once when the app opens.
  async function start() {
    for (const entry of discover().values()) {
      const ext = { ...entry, catalogs: entry.manifest ? readCatalogs(entry.dir) : {}, active: false, handlers: new Map(), disposers: [], rev: ++revs };
      ext.error = entry.error ? `${entry.error}${entry.detail ? `: ${entry.detail}` : ''}` : null;
      loaded.set(ext.id, ext);
      if (ext.manifest && isEnabled(ext.id)) await activate(ext);
    }
    onChange();
  }

  // Stops one extension, reads its folder again and starts it if it is on.
  async function reload(id) {
    const old = loaded.get(id);
    if (old?.active) await deactivate(old);
    const entry = discover().get(id);
    if (!entry) {
      loaded.delete(id);
      onChange();
      return { ok: true };
    }
    const ext = { ...entry, catalogs: entry.manifest ? readCatalogs(entry.dir) : {}, active: false, handlers: new Map(), disposers: [], rev: ++revs };
    ext.error = entry.error ? `${entry.error}${entry.detail ? `: ${entry.detail}` : ''}` : null;
    loaded.set(id, ext);
    if (ext.manifest && isEnabled(id)) await activate(ext);
    onChange();
    return ext.error ? { error: 'failed', detail: ext.error } : { ok: true };
  }

  async function setEnabled(id, on) {
    const ext = loaded.get(id);
    if (!ext?.manifest) return { error: 'notFound' };
    state.disabled = state.disabled.filter((x) => x !== id);
    if (!on) state.disabled.push(id);
    saveState();
    if (on && !ext.active) await activate(ext);
    if (!on && ext.active) await deactivate(ext);
    onChange();
    return ext.error ? { error: 'failed', detail: ext.error } : { ok: true };
  }

  // Copies the folder into userDir/<id>. Replaces an installed copy with the same id.
  // enable: false keeps it turned off if it was (an automatic update of a turned-off extension).
  async function install(srcDir, { enable = true } = {}) {
    const src = path.resolve(srcDir);
    const { manifest, error, detail } = readManifest(src);
    if (error) return { error, detail };
    const dest = path.join(userDir, manifest.id);
    if (path.resolve(dest) !== src) {
      if (inside(path.resolve(dest), src) || inside(src, path.resolve(dest))) return { error: 'badFolder' };
      const old = loaded.get(manifest.id);
      if (old?.active) await deactivate(old);
      fs.rmSync(dest, { recursive: true, force: true });
      fs.mkdirSync(userDir, { recursive: true });
      fs.cpSync(src, dest, { recursive: true, filter: (f) => !/[\\/](node_modules|\.git)$/.test(f) || f === src });
    }
    if (enable) {
      state.disabled = state.disabled.filter((x) => x !== manifest.id);
      saveState();
    }
    const res = await reload(manifest.id);
    return res.error ? { ...res, id: manifest.id } : { ok: true, id: manifest.id };
  }

  // Removes an installed one. A bundled one cannot be removed, only turned off; if an installed
  // copy was replacing it, the bundled one comes back.
  async function uninstall(id) {
    const ext = loaded.get(id);
    if (!ext || ext.builtIn) return { error: 'builtIn' };
    if (ext.active) await deactivate(ext);
    fs.rmSync(ext.dir, { recursive: true, force: true });
    return reload(id);
  }

  // Shows or hides an extension in one place of the window. Only the window reads it.
  function setOption(id, place, on) {
    if (!loaded.get(id)?.manifest || !PLACE_RE.test(String(place))) return { error: 'notFound' };
    const opts = { ...state.options[id] };
    if (on) delete opts[place];
    else opts[place] = false;
    if (Object.keys(opts).length) state.options[id] = opts;
    else delete state.options[id];
    saveState();
    onChange();
    return { ok: true };
  }

  // Puts the extension's icons (its screen, its buttons) on the left bar ('activity') or the top
  // bar ('top'). Only the window reads it. The manifest's bar is kept as the default.
  function setBar(id, bar) {
    const ext = loaded.get(id);
    if (!ext?.manifest || !BARS.includes(bar)) return { error: 'notFound' };
    const opts = { ...state.options[id] };
    if (bar === (ext.manifest.bar || DEFAULT_BAR)) delete opts.bar;
    else opts.bar = bar;
    if (Object.keys(opts).length) state.options[id] = opts;
    else delete state.options[id];
    saveState();
    onChange();
    return { ok: true };
  }

  const projectsOf = (id) => {
    const projects = state.options[id]?.projects;
    return Array.isArray(projects) ? projects.filter((cwd) => typeof cwd === 'string') : null;
  };

  // Makes the extension available only in some projects (office folders); null: in all of them.
  // It keeps running: the window and main.js hide it in the other offices.
  function setProjects(id, projects) {
    if (!loaded.get(id)?.manifest) return { error: 'notFound' };
    if (projects !== null && !(Array.isArray(projects) && projects.every((cwd) => typeof cwd === 'string' && path.isAbsolute(cwd)))) return { error: 'badProjects' };
    const opts = { ...state.options[id] };
    if (projects) opts.projects = [...new Set(projects)];
    else delete opts.projects;
    if (Object.keys(opts).length) state.options[id] = opts;
    else delete state.options[id];
    saveState();
    onChange();
    return { ok: true };
  }

  const availableIn = (id, cwd) => projectsOf(id)?.includes(cwd) ?? true;

  // An office's folder moved: the extensions of that project follow it.
  function relinkProject(from, to) {
    let changed = false;
    for (const id of Object.keys(state.options)) {
      const projects = projectsOf(id);
      if (!projects?.includes(from)) continue;
      state.options[id] = { ...state.options[id], projects: [...new Set(projects.map((cwd) => (cwd === from ? to : cwd)))] };
      changed = true;
    }
    if (!changed) return;
    saveState();
    onChange();
  }

  async function invoke(id, channel, args) {
    const ext = loaded.get(id);
    const fn = ext?.active && ext.handlers.get(String(channel));
    if (!fn) throw new Error(`extension ${id} has no handler for "${channel}"`);
    return fn(...(Array.isArray(args) ? args : []));
  }

  // Path of a file of an active extension, for the mo-ext:// protocol (null outside it).
  // Code of a turned-off extension is not served; its icon is (the store shows it).
  function fileFor(id, rel) {
    const ext = loaded.get(id);
    if (!ext?.manifest) return null;
    if (!ext.active && rel !== ext.manifest.iconFile) return null;
    const dir = path.resolve(ext.dir);
    const file = path.resolve(dir, rel);
    return inside(file, dir) && file !== dir ? file : null;
  }

  // The phone part of an active extension: { js, css, strings } (null without one).
  function phoneFiles(id) {
    const ext = loaded.get(id);
    if (!ext?.active || !ext.manifest?.phone) return null;
    const read = (rel) => (rel ? fs.readFileSync(path.join(ext.dir, rel), 'utf8') : '');
    try {
      return { js: read(ext.manifest.phone), css: read(ext.manifest.phoneStyle), strings: strings(id) };
    } catch (err) {
      console.warn(`[extensions] ${id} phone files:`, err.message);
      return null;
    }
  }

  // README.md of the extension (Markdown), for the store's details page.
  function readme(id) {
    const ext = loaded.get(id);
    if (!ext) return '';
    for (const name of ['README.md', 'readme.md', 'Readme.md']) {
      try {
        return fs.readFileSync(path.join(ext.dir, name), 'utf8').slice(0, README_MAX);
      } catch {}
    }
    return '';
  }

  function list() {
    const l = lang();
    return [...loaded.values()].map((ext) => ({
      id: ext.id,
      name: ext.manifest ? localized(ext.manifest.name, l) : ext.folder,
      description: ext.manifest ? localized(ext.manifest.description, l) : '',
      version: ext.manifest?.version || '',
      author: ext.manifest?.author || '',
      builtIn: ext.builtIn,
      rev: ext.rev,
      overrides: !!ext.overrides,
      dir: ext.dir,
      valid: !!ext.manifest,
      enabled: !!ext.manifest && isEnabled(ext.id),
      active: ext.active,
      error: ext.error,
      options: { ...state.options[ext.id] },
      bar: (BARS.includes(state.options[ext.id]?.bar) && state.options[ext.id].bar) || ext.manifest?.bar || DEFAULT_BAR,
      defaultBar: ext.manifest?.bar || DEFAULT_BAR,
      projects: projectsOf(ext.id), // null: every project
      icon: ext.manifest?.icon || null,
      iconFile: ext.manifest?.iconFile || null,
      renderer: ext.manifest?.renderer || null,
      style: ext.manifest?.style || null,
      phone: ext.manifest?.phone || null,
    }));
  }

  // Texts of one extension in the current language with English under it, for the window.
  function strings(id) {
    const ext = loaded.get(id);
    if (!ext) return {};
    const l = lang();
    return { ...ext.catalogs[FALLBACK_LANG], ...ext.catalogs[l.split('-')[0]], ...ext.catalogs[l] };
  }

  // Calls fn on every active extension that registered for an app event.
  function emit(event, ...args) {
    for (const ext of loaded.values()) {
      if (!ext.active) continue;
      for (const fn of ext.listeners?.[event] || []) {
        try {
          fn(...args);
        } catch (err) {
          console.warn(`[extensions] ${ext.id} on ${event}:`, err);
        }
      }
    }
  }

  return { start, reload, setEnabled, setOption, setBar, setProjects, availableIn, relinkProject, install, uninstall, invoke, callExposed, fileFor, phoneFiles, readme, list, strings, emit, get: (id) => loaded.get(id) };
}

module.exports = { createExtensionHost, readManifest, localized, createStorage, ID_RE, BARS };
