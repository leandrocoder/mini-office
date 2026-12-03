// Checks if a newer Mini Office is on main. The GitHub Pages workflow publishes version.json
// with the last commit on main (scripts/build-site.js), and the app compares it with the
// commit it was built from (build.json, written by scripts/package.js). Nothing is
// downloaded or installed: the app only shows that there is an update.
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

const REPO_URL = 'https://github.com/leandrocoder/mini-office';
const VERSION_URL = 'https://leandrocoder.github.io/mini-office/version.json';
const FIRST_CHECK_MS = 20 * 1000;
const CHECK_EVERY_MS = 3 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 15000;

const time = (iso) => {
  const n = Date.parse(iso || '');
  return Number.isFinite(n) ? n : null;
};
const sha = (commit) => String(commit || '').replace(/\+$/, '');

// version.json as published by build-site.js. Anything else becomes null.
function cleanRemote(raw) {
  if (!raw || typeof raw !== 'object' || time(raw.at) === null) return null;
  const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
  return {
    at: new Date(time(raw.at)).toISOString(),
    commit: str(raw.commit, 40).replace(/[^0-9a-f]/gi, ''),
    title: str(raw.title, 200),
    branch: str(raw.branch, 120),
    pr: Number.isInteger(raw.pr) && raw.pr > 0 ? raw.pr : null,
  };
}

// local: { commit, committedAt, at } of this build. committedAt is the commit's date; old
// builds only have at (the build time, which is always after the commit).
function isNewer(local, remote) {
  if (!local || !remote) return false;
  if (remote.commit && sha(local.commit) && remote.commit.startsWith(sha(local.commit))) return false;
  if (remote.commit && sha(local.commit) && sha(local.commit).startsWith(remote.commit)) return false;
  const mine = time(local.committedAt) ?? time(local.at);
  const theirs = time(remote.at);
  return mine !== null && theirs !== null && theirs > mine;
}

// Link to the changes between this build and main (or to the commit list if this build has
// no commit).
function changesUrl(local, remote) {
  const from = sha(local?.commit);
  if (from && remote?.commit) return `${REPO_URL}/compare/${from}...${remote.commit}`;
  return `${REPO_URL}/commits/main`;
}

function readBuildFile(file) {
  try {
    const b = JSON.parse(fs.readFileSync(file, 'utf8'));
    return { commit: String(b.commit || ''), committedAt: String(b.committedAt || ''), at: String(b.at || '') };
  } catch {
    return null;
  }
}

// Running from the repo (npm start): no build.json, so it asks git.
function readGit(dir) {
  return new Promise((resolve) => {
    execFile('git', ['log', '-1', '--format=%h|%cI'], { cwd: dir, timeout: 5000 }, (err, out) => {
      if (err) return resolve(null);
      const [commit, committedAt] = String(out).trim().split('|');
      resolve(commit && committedAt ? { commit, committedAt, at: '' } : null);
    });
  });
}

async function localBuild(appDir) {
  return readBuildFile(path.join(appDir, 'src', 'remote', 'ui', 'build.json')) || (await readGit(appDir));
}

async function fetchRemote(fetchFn, url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    // The query skips the GitHub Pages cache (10 min).
    const res = await fetchFn(`${url}?t=${Date.now()}`, { cache: 'no-store', signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const remote = cleanRemote(await res.json());
    if (!remote) throw new Error('bad version.json');
    return remote;
  } finally {
    clearTimeout(timer);
  }
}

// state: { enabled, checking, checkedAt, error, available, local, remote, url }
function createUpdateChecker({ appDir, fetchFn = fetch, url = VERSION_URL, onChange = () => {}, enabled = true }) {
  let state = { enabled, checking: false, checkedAt: null, error: false, available: false, local: null, remote: null, url: null };
  let timer = null;
  let running = null;

  const set = (patch) => {
    state = { ...state, ...patch };
    onChange(state);
  };

  async function check() {
    if (running) return running;
    running = (async () => {
      set({ checking: true });
      try {
        const local = state.local || (await localBuild(appDir));
        const remote = await fetchRemote(fetchFn, url);
        const available = isNewer(local, remote);
        set({ checking: false, error: false, checkedAt: Date.now(), local, remote, available, url: available ? changesUrl(local, remote) : null });
      } catch (err) {
        console.warn('[updates] check failed', err.message);
        set({ checking: false, error: true, checkedAt: Date.now() });
      } finally {
        running = null;
      }
      return state;
    })();
    return running;
  }

  function schedule(delay) {
    clearTimeout(timer);
    timer = state.enabled ? setTimeout(() => check().finally(() => schedule(CHECK_EVERY_MS)), delay) : null;
    timer?.unref?.();
  }

  return {
    start() {
      // Settings > About shows this build right away, before the first check.
      localBuild(appDir).then((local) => !state.local && set({ local }));
      schedule(FIRST_CHECK_MS);
    },
    stop: () => clearTimeout(timer),
    check,
    get: () => state,
    setEnabled(on) {
      if (on === state.enabled) return;
      set(on ? { enabled: true } : { enabled: false, available: false, url: null });
      schedule(on ? FIRST_CHECK_MS : 0);
    },
  };
}

module.exports = { createUpdateChecker, isNewer, cleanRemote, changesUrl, readBuildFile, VERSION_URL, REPO_URL };
