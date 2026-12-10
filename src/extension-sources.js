// Extensions from git repositories: the official one (recommended, and kept up to date by itself once
// installed) and
// any other repo the user installs from. A repo holds one extension (extension.json at its root) or
// several (one per folder: <name>/extension.json, or extensions/<name>/extension.json).
//
// Each repo is cloned (shallow) into cacheDir/<hash>, and its extension folders are installed with
// the host's install() (copied into <data>/extensions/<id>). What came from where is kept in
// stateFile: origins[id] = { url, ref, subdir, tree, official }. tree is the git hash of the
// extension's folder, so an update is a change in that folder; a commit elsewhere in the repo is not.
//
// Official extensions: nothing is installed by itself. The ones of the official repo that are not
// installed show as recommended (recommended(), with a data URL of their icon), and the user installs
// them with one click (installRecommended). Once installed they update by themselves. autoInstall
// (the smoke test) installs them all instead, unless the user uninstalled one (skipped). Extensions from other repos only show that an update is available;
// the user installs it (their code runs with full access).
//
// No Electron here, so it can be tested.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { readManifest, localized } = require('./extensions');

const OFFICIAL_REPO = 'https://github.com/leandrocoder/mini-office-extensions.git';
const MANIFEST = 'extension.json';
const REF_RE = /^[\w][\w./-]{0,99}$/;
const GIT_TIMEOUT_MS = 3 * 60 * 1000;
const ICON_TYPES = { svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };

// Runs git. Rejects with err.code = 'noGit' when git is not installed.
function runGit(args, { cwd, env } = {}) {
  return new Promise((resolve, reject) => {
    execFile('git', args, { cwd, env, timeout: GIT_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (!err) return resolve(String(stdout).trim());
      const e = new Error(String(stderr || err.message).trim().split('\n').slice(-3).join('\n'));
      e.code = err.code === 'ENOENT' ? 'noGit' : 'gitFailed';
      reject(e);
    });
  });
}

// What the user typed -> { url, ref } or null. Accepts "owner/repo" (GitHub), "github.com/owner/repo",
// an https/ssh/git URL, "user@host:path" or a local folder. "#name" at the end picks a branch or tag;
// a non-empty `branch` (the Branch field) wins over it.
function parseRepo(input, branch = '') {
  let text = String(input || '').trim();
  if (!text || text.startsWith('-')) return null;
  let ref = '';
  const hash = text.lastIndexOf('#');
  if (hash > 0) {
    ref = text.slice(hash + 1).trim();
    text = text.slice(0, hash).trim();
  }
  const picked = String(branch || '').trim();
  if (picked) ref = picked;
  if (ref && !REF_RE.test(ref)) return null;
  let url;
  if (/^[\w-][\w.-]*\/[\w.-]+$/.test(text)) url = `https://github.com/${text.replace(/\.git$/, '')}.git`;
  else if (/^(github\.com|gitlab\.com|bitbucket\.org|codeberg\.org)\//i.test(text)) url = `https://${text}`;
  else if (/^(https?|ssh|git):\/\//i.test(text) || /^[\w.-]+@[\w.-]+:[^\s]+$/.test(text)) url = text;
  else if (/^file:\/\//i.test(text)) url = text;
  else if (text.startsWith('~/')) url = path.join(os.homedir(), text.slice(2));
  else if (path.isAbsolute(text)) url = text;
  else return null;
  url = url.replace(/\/+$/, '');
  if (/\s/.test(url)) return null;
  return { url, ref };
}

// The extension folders of a cloned repo: [{ subdir, manifest?, error? }] (subdir '' = the root).
function findExtensions(dir) {
  if (fs.existsSync(path.join(dir, MANIFEST))) return [{ subdir: '', ...readManifest(dir) }];
  const found = [];
  for (const base of ['', 'extensions']) {
    let names = [];
    try {
      names = fs.readdirSync(path.join(dir, base)).sort();
    } catch {
      continue;
    }
    for (const name of names) {
      if (name.startsWith('.') || name === 'node_modules') continue;
      const sub = path.join(dir, base, name);
      if (!fs.existsSync(path.join(sub, MANIFEST))) continue;
      found.push({ subdir: base ? `${base}/${name}` : name, ...readManifest(sub) });
    }
  }
  return found;
}

const sameRepo = (a, b) => !!a && !!b && a.url === b.url && (a.ref || '') === (b.ref || '');
const repoKey = (spec) => crypto.createHash('sha1').update(`${spec.url}#${spec.ref || ''}`).digest('hex').slice(0, 16);

// host: the extension host (install, uninstall, get, list). env() -> env for git (PATH, no prompts).
// onChange() -> origins, updates or the status changed (to tell the window).
function createExtensionSources({ host, cacheDir, stateFile, officialRepo = OFFICIAL_REPO, autoInstall = false, env = () => process.env, git = runGit, lang = () => 'en', onChange = () => {} }) {
  const official = parseRepo(officialRepo) || { url: officialRepo, ref: '' };
  let state = { origins: {}, updates: {}, skipped: [], recommended: [] };
  try {
    const raw = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    if (raw && typeof raw === 'object') {
      state.origins = raw.origins && typeof raw.origins === 'object' ? raw.origins : {};
      state.updates = raw.updates && typeof raw.updates === 'object' ? raw.updates : {};
      state.skipped = Array.isArray(raw.skipped) ? raw.skipped.filter((id) => typeof id === 'string') : [];
      state.recommended = Array.isArray(raw.recommended) ? raw.recommended.filter((x) => x && typeof x.id === 'string') : [];
    }
  } catch {}
  const save = () => {
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    fs.writeFileSync(stateFile, JSON.stringify(state, null, 2));
  };

  let busy = null; // 'official' | 'check' | 'fetch' | 'install' while git works
  let lastError = null; // { code, detail } of the last automatic check
  let checkedAt = null;

  // One git job at a time: two clones of the same folder would trip on each other.
  let chain = Promise.resolve();
  const serial = (fn) => {
    const run = chain.then(fn, fn);
    chain = run.catch(() => {});
    return run;
  };
  const setBusy = (what) => {
    busy = what;
    onChange();
  };

  const gitEnv = async () => ({ ...(await env()), GIT_TERMINAL_PROMPT: '0' });

  // Clones the repo, or brings the clone up to date. Returns its folder.
  async function fetchRepo(spec) {
    const dir = path.join(cacheDir, repoKey(spec));
    const e = await gitEnv();
    if (fs.existsSync(path.join(dir, '.git'))) {
      try {
        await git(['fetch', '--depth', '1', '--no-tags', 'origin', spec.ref || 'HEAD'], { cwd: dir, env: e });
        await git(['reset', '--hard', '--quiet', 'FETCH_HEAD'], { cwd: dir, env: e });
        return dir;
      } catch (err) {
        if (err.code === 'noGit') throw err;
        // A broken clone: start over below.
      }
    }
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(cacheDir, { recursive: true });
    const args = ['clone', '--depth', '1', '--no-tags', '--quiet'];
    if (spec.ref) args.push('--branch', spec.ref);
    await git([...args, '--', spec.url, dir], { env: e });
    return dir;
  }

  async function treeOf(dir, subdir) {
    return git(['rev-parse', subdir ? `HEAD:${subdir}` : 'HEAD^{tree}'], { cwd: dir, env: await gitEnv() });
  }

  // The repo's branches (from the clone's origin) and which one is the default.
  async function branchesOf(dir) {
    const e = await gitEnv();
    const out = await git(['ls-remote', '--symref', 'origin', 'HEAD', 'refs/heads/*'], { cwd: dir, env: e }).catch(() => '');
    const branches = [];
    let defaultBranch = '';
    for (const line of out.split('\n')) {
      const sym = line.match(/^ref: refs\/heads\/(\S+)\s+HEAD$/);
      if (sym) defaultBranch = sym[1];
      const head = line.match(/^[0-9a-f]+\s+refs\/heads\/(\S+)$/);
      if (head && REF_RE.test(head[1])) branches.push(head[1]);
    }
    branches.sort((a, b) => (a === defaultBranch ? -1 : b === defaultBranch ? 1 : a.localeCompare(b)));
    return { branches: branches.slice(0, 200), defaultBranch };
  }

  const failure = (err) => ({ error: err.code === 'noGit' ? 'noGit' : 'gitFailed', detail: err.message });

  // Installs one folder of a fetched repo and remembers where it came from.
  async function installOne(spec, dir, subdir, { isOfficial = false, enable = true } = {}) {
    const res = await host.install(path.join(dir, subdir), { enable });
    if (res.error && !res.id) return res;
    state.origins[res.id] = { url: spec.url, ref: spec.ref || '', subdir, tree: await treeOf(dir, subdir).catch(() => ''), official: isOfficial };
    delete state.updates[res.id];
    state.skipped = state.skipped.filter((id) => id !== res.id);
    save();
    return res;
  }

  // ---------- What the user does ----------

  // Fetches a repo and lists its extensions, for the user to pick. branch: the Branch field (a
  // branch or tag; empty = "#ref" in the input or the repo's default branch).
  function preview(input, branch = '') {
    const spec = parseRepo(input, branch);
    if (!spec) return Promise.resolve({ error: 'badRepo' });
    return serial(async () => {
      setBusy('fetch');
      try {
        const dir = await fetchRepo(spec);
        const items = findExtensions(dir).map((x) => {
          const id = x.manifest?.id;
          const installed = id ? host.get(id) : null;
          return {
            subdir: x.subdir,
            id: id || null,
            name: x.manifest ? localized(x.manifest.name, lang()) : x.subdir || spec.url,
            description: x.manifest ? localized(x.manifest.description, lang()) : '',
            version: x.manifest?.version || '',
            error: x.error ? `${x.error}${x.detail ? `: ${x.detail}` : ''}` : null,
            installed: !!installed?.manifest,
            sameSource: !!id && sameRepo(state.origins[id], spec) && state.origins[id].subdir === x.subdir,
          };
        });
        const { branches, defaultBranch } = await branchesOf(dir);
        if (!items.length) return { error: 'noExtensions', url: spec.url, ref: spec.ref, branches, defaultBranch };
        return { url: spec.url, ref: spec.ref, official: sameRepo(spec, official), items, branches, defaultBranch };
      } catch (err) {
        return failure(err);
      } finally {
        setBusy(null);
      }
    });
  }

  // Installs the chosen folders of a repo (subdirs from preview()), from the same branch.
  function install(input, subdirs, branch = '') {
    const spec = parseRepo(input, branch);
    if (!spec) return Promise.resolve({ error: 'badRepo' });
    return serial(async () => {
      setBusy('install');
      try {
        const dir = await fetchRepo(spec);
        const valid = new Set(findExtensions(dir).filter((x) => x.manifest).map((x) => x.subdir));
        const installed = [];
        const errors = [];
        for (const subdir of Array.isArray(subdirs) ? subdirs : []) {
          if (!valid.has(subdir)) {
            errors.push({ subdir, error: 'noManifest' });
            continue;
          }
          const res = await installOne(spec, dir, subdir, { isOfficial: sameRepo(spec, official) });
          if (res.id) installed.push(res.id);
          if (res.error) errors.push({ subdir, ...res });
        }
        return { installed, errors };
      } catch (err) {
        return failure(err);
      } finally {
        setBusy(null);
      }
    });
  }

  // Installs the new version of an extension that came from a repo.
  function update(id) {
    const origin = state.origins[id];
    if (!origin) return Promise.resolve({ error: 'notFromRepo' });
    return serial(async () => {
      setBusy('install');
      try {
        const dir = await fetchRepo(origin);
        if (!fs.existsSync(path.join(dir, origin.subdir, MANIFEST))) return { error: 'noManifest' };
        const enable = !host.list().find((e) => e.id === id) || host.list().find((e) => e.id === id).enabled;
        return await installOne(origin, dir, origin.subdir, { isOfficial: origin.official, enable });
      } catch (err) {
        return failure(err);
      } finally {
        setBusy(null);
      }
    });
  }

  // Moves an extension that came from a repo to another branch or tag of the same repo (empty =
  // the repo's default branch) and installs it from there. It keeps the same folder of the repo when
  // the extension is there, or looks for its id elsewhere in the repo.
  function switchRef(id, branch) {
    const origin = state.origins[id];
    if (!origin) return Promise.resolve({ error: 'notFromRepo' });
    const ref = String(branch || '').trim();
    if (ref && !REF_RE.test(ref)) return Promise.resolve({ error: 'badBranch' });
    const spec = { url: origin.url, ref };
    return serial(async () => {
      setBusy('install');
      try {
        const dir = await fetchRepo(spec);
        const found = findExtensions(dir).filter((x) => x.manifest?.id === id);
        const pick = found.find((x) => x.subdir === origin.subdir) || found[0];
        if (!pick) return { error: 'notInBranch', detail: ref };
        const enable = host.list().find((e) => e.id === id)?.enabled !== false;
        return await installOne(spec, dir, pick.subdir, { isOfficial: sameRepo(spec, official), enable });
      } catch (err) {
        return failure(err);
      } finally {
        setBusy(null);
      }
    });
  }

  // The branches of the repo an installed extension came from, for the branch picker.
  function branches(id) {
    const origin = state.origins[id];
    if (!origin) return Promise.resolve({ error: 'notFromRepo' });
    return serial(async () => {
      try {
        return await branchesOf(await fetchRepo(origin));
      } catch (err) {
        return failure(err);
      }
    });
  }

  // An extension was uninstalled: forget where it came from. An official one stays out.
  function forget(id) {
    if (state.origins[id]?.official && !state.skipped.includes(id)) state.skipped.push(id);
    delete state.origins[id];
    delete state.updates[id];
    save();
    onChange();
  }

  // ---------- By itself ----------

  // Official repo: installs the ones not there yet, updates the ones that changed.
  // Other repos: notes which have an update. Called when the app opens and every few hours.
  function refresh() {
    return serial(async () => {
      setBusy(Object.values(state.origins).some((o) => o.official) ? 'check' : 'official');
      try {
        return await refreshNow();
      } finally {
        checkedAt = new Date().toISOString();
        setBusy(null);
      }
    });
  }

  async function refreshNow() {
      const result = { installed: [], updated: [], available: [], errors: [] };
      try {
        const dir = await fetchRepo(official);
        const recommended = [];
        for (const x of findExtensions(dir)) {
          const id = x.manifest?.id;
          if (!id) continue;
          const origin = state.origins[id];
          const here = host.get(id);
          recommended.push(recommendation(dir, x)); // shown while it is not installed
          if (origin?.official && here?.manifest) {
            const tree = await treeOf(dir, x.subdir).catch(() => '');
            if (tree && tree === origin.tree && origin.subdir === x.subdir) continue;
            const enabled = host.list().find((e) => e.id === id)?.enabled !== false;
            const res = await installOne(official, dir, x.subdir, { isOfficial: true, enable: enabled });
            (res.error ? result.errors : result.updated).push(res.error ? { id, ...res } : id);
          } else if (!here && autoInstall && !state.skipped.includes(id)) {
            const res = await installOne(official, dir, x.subdir, { isOfficial: true });
            (res.error ? result.errors : result.installed).push(res.error ? { id, ...res } : id);
          }
        }
        state.recommended = recommended;
        lastError = null;
      } catch (err) {
        lastError = failure(err);
        result.errors.push({ id: null, ...lastError });
      }
      // Other repos: one fetch per repo.
      const groups = new Map();
      for (const [id, origin] of Object.entries(state.origins)) {
        if (origin.official || !host.get(id)) continue;
        const key = repoKey(origin);
        if (!groups.has(key)) groups.set(key, { spec: origin, ids: [] });
        groups.get(key).ids.push(id);
      }
      for (const { spec, ids } of groups.values()) {
        try {
          const dir = await fetchRepo(spec);
          for (const id of ids) {
            const origin = state.origins[id];
            const tree = await treeOf(dir, origin.subdir).catch(() => '');
            if (tree && tree !== origin.tree) {
              state.updates[id] = tree;
              result.available.push(id);
            } else delete state.updates[id];
          }
        } catch (err) {
          result.errors.push({ id: null, url: spec.url, ...failure(err) });
        }
      }
      save();
      return result;
  }

  // What the window needs to show an official extension that is not installed. The icon goes as a
  // data URL: the clone is not served over mo-ext://.
  function recommendation(dir, x) {
    const m = x.manifest;
    let iconData = null;
    const type = m.iconFile && ICON_TYPES[path.extname(m.iconFile).slice(1).toLowerCase()];
    if (type) {
      try {
        const data = fs.readFileSync(path.join(dir, x.subdir, m.iconFile));
        if (data.length <= 64 * 1024) iconData = `data:${type};base64,${data.toString('base64')}`;
      } catch {}
    }
    return { id: m.id, subdir: x.subdir, name: m.name, description: m.description || '', version: m.version || '', author: m.author || '', icon: m.icon || null, iconData };
  }

  // The official extensions that are not installed (state.recommended has all of them, so one that is
  // uninstalled shows up again right away), in the app's language.
  function recommended() {
    return state.recommended
      .filter((x) => !host.get(x.id))
      .map((x) => ({ ...x, name: localized(x.name, lang()) || x.id, description: localized(x.description, lang()) }));
  }

  // Installs one recommended extension from the official repo.
  async function installRecommended(id) {
    const item = state.recommended.find((x) => x.id === id);
    if (!item) return { error: 'notFromRepo' };
    const res = await install(official.url, [item.subdir], official.ref);
    if (res.error) return res;
    if (res.errors.length) return res.errors[0];
    onChange();
    return { id };
  }

  // Where an extension came from, for the window: null when it was not installed from a repo.
  function info(id) {
    const origin = state.origins[id];
    if (!origin) return null;
    return { url: origin.url, ref: origin.ref || '', subdir: origin.subdir, official: !!origin.official, update: !!state.updates[id] };
  }

  const status = () => ({ busy, error: lastError, checkedAt, official: official.url, recommended: recommended() });

  return { preview, install, update, switchRef, branches, forget, refresh, info, status, recommended, installRecommended, official: official.url };
}

module.exports = { createExtensionSources, parseRepo, findExtensions, runGit, OFFICIAL_REPO };
