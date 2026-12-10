// npm packages of an extension. An extension can have a package.json with "dependencies"; before
// its main.js starts, the app installs them into the extension's own node_modules with the npm of
// the computer (no rebuild of the app, nothing shared with other extensions or with the app). They
// install again only when package.json or package-lock.json changes.
//
// Only "dependencies" install (not devDependencies), and with --ignore-scripts: install scripts of
// packages never run. Packages that need them (native modules compiled on install) are not
// supported; plain JavaScript packages are.
//
// No Electron here, so it can be tested.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');

const STAMP = '.mini-office-deps'; // in node_modules: hash of what was installed
const NPM_TIMEOUT_MS = 5 * 60 * 1000;

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

// What decides a new install: package.json and the lock, if there is one. null: nothing to install.
function depsHash(dir) {
  const pkg = readJson(path.join(dir, 'package.json'));
  const deps = pkg && typeof pkg.dependencies === 'object' && pkg.dependencies ? pkg.dependencies : null;
  if (!deps || !Object.keys(deps).length) return null;
  const hash = crypto.createHash('sha1').update(JSON.stringify(deps));
  try {
    hash.update(fs.readFileSync(path.join(dir, 'package-lock.json')));
  } catch {}
  return hash.digest('hex');
}

function installed(dir) {
  try {
    return fs.readFileSync(path.join(dir, 'node_modules', STAMP), 'utf8').trim();
  } catch {
    return '';
  }
}

const needsInstall = (dir) => {
  const want = depsHash(dir);
  return !!want && installed(dir) !== want;
};

function runNpm(args, { cwd, env }) {
  return new Promise((resolve, reject) => {
    const win = process.platform === 'win32';
    execFile(win ? 'npm.cmd' : 'npm', args, { cwd, env, timeout: NPM_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024, shell: win }, (err, stdout, stderr) => {
      if (!err) return resolve();
      const e = new Error(String(stderr || err.message).trim().split('\n').slice(-6).join('\n'));
      e.code = err.code === 'ENOENT' ? 'noNpm' : 'npmFailed';
      reject(e);
    });
  });
}

// Installs when needed. Returns null (ready) or { error: 'noNpm' | 'npmFailed', detail }.
async function ensureDeps(dir, { env = process.env, npm = runNpm } = {}) {
  const want = depsHash(dir);
  if (!want || installed(dir) === want) return null;
  const lock = fs.existsSync(path.join(dir, 'package-lock.json'));
  const args = lock
    ? ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund']
    : ['install', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund', '--no-package-lock'];
  try {
    await npm(args, { cwd: dir, env: { ...env, npm_config_update_notifier: 'false' } });
  } catch (err) {
    return { error: err.code === 'noNpm' ? 'noNpm' : 'npmFailed', detail: err.message };
  }
  fs.mkdirSync(path.join(dir, 'node_modules'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'node_modules', STAMP), want);
  return null;
}

module.exports = { ensureDeps, needsInstall, depsHash };
