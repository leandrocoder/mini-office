// Builds Mini Office.app in dist/ (on Linux, the folder dist/Mini Office-linux-<arch>/ with the
// mini-office executable). With --production the code goes protected:
// - main process (src/*.js) compiled to V8 bytecode, without the source;
// - renderer and preload obfuscated;
// - Electron Fuses: no running as Node, no NODE_OPTIONS nor --inspect, and the app only opens
//   when app.asar is intact (its digest goes in the binary);
// - signed at the end with a local self-signed certificate (no Developer ID yet).
// Without --production (dev build) none of that, only the signing.
// Then it checks the app by opening it in a temporary profile (MINI_OFFICE_SMOKE).
// MINI_OFFICE_SKIP_SMOKE=1 skips that check: update.sh sets it, so an update doesnt run the UI
// test on the machine of whoever is updating (the test is for whoever changes the code).
// Usage: npm run package (dev) or npm run package:production
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const JavaScriptObfuscator = require('javascript-obfuscator');
const { flipFuses, FuseVersion, FuseV1Options } = require('@electron/fuses');

const root = path.join(__dirname, '..');
const PRODUCTION = process.argv.includes('--production');
const electronBin = require('electron'); // caminho do Electron de desenvolvimento (mesma versão do app)
const electronVersion = require('electron/package.json').version;
const MAC = process.platform === 'darwin';
const LINUX_BIN = 'mini-office';

// Files that run in the browser (renderer, preload).
const OBFUSCATE = ['src/preload.js', 'src/renderer/renderer.js', 'src/renderer/office-room.js', 'src/renderer/office-hub.js', 'src/renderer/extensions.js', 'src/renderer/extension-store.js'];
// The phone page's loader (src/remote) lives on GitHub Pages; the app doesnt use it (the phone
// access is the Remote extension's).
const DROP = ['src/remote'];

const OBFUSCATOR_OPTIONS = {
  compact: true,
  target: 'browser',
  identifierNamesGenerator: 'hexadecimal',
  renameGlobals: false, // as funções globais do renderer continuam com o mesmo nome
  stringArray: true,
  stringArrayEncoding: ['base64'],
  stringArrayThreshold: 0.75,
  splitStrings: false,
  controlFlowFlattening: false, // deixaria o terminal e as listas lentos
  deadCodeInjection: false,
  selfDefending: false,
  sourceMap: false,
};

function obfuscate(file) {
  const code = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file, JavaScriptObfuscator.obfuscate(code, OBFUSCATOR_OPTIONS).getObfuscatedCode());
}

// Time and commit of the build (src/build.json): the update check compares them with main.
function writeBuildInfo(file) {
  let commit = '';
  let committedAt = ''; // commit date: the update check compares it with main (src/updates.js)
  try {
    commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root }).toString().trim();
    committedAt = execFileSync('git', ['log', '-1', '--format=%cI'], { cwd: root }).toString().trim();
    if (execFileSync('git', ['status', '--porcelain'], { cwd: root }).toString().trim()) commit += '+';
  } catch {}
  fs.writeFileSync(file, JSON.stringify({ at: new Date().toISOString(), commit, committedAt }));
}

async function prepare({ buildPath }) {
  const at = (p) => path.join(buildPath, p);
  for (const f of DROP) fs.rmSync(at(f), { recursive: true, force: true });
  writeBuildInfo(at('src/build.json'));
  // Where the app was built from: "Update available" runs update.sh in this repo (src/main.js).
  fs.writeFileSync(at('source.json'), JSON.stringify({ repo: root, production: PRODUCTION }));
  if (!PRODUCTION) return;
  for (const f of OBFUSCATE) obfuscate(at(f));
  const mainFiles = fs
    .readdirSync(at('src'))
    .filter((f) => f.endsWith('.js') && f !== 'preload.js')
    .map((f) => at(path.join('src', f)));
  execFileSync(electronBin, [path.join(__dirname, 'compile-bytecode.js'), ...mainFiles], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    stdio: 'inherit',
  });
}

// The same certificate on every build keeps the app's identity, so macOS keeps the permissions
// it was given (scripts/mac/signing-identity.sh creates it once). Without it, ad-hoc ("-"): it
// changes every build and macOS asks for the permissions again after each update.
const SIGNING_NAME = 'Mini Office Local Signing';
function signingIdentity() {
  try {
    execFileSync('bash', [path.join(__dirname, 'mac', 'signing-identity.sh')], { stdio: 'inherit' });
    return SIGNING_NAME;
  } catch {
    console.warn(`Signing ad-hoc: "${SIGNING_NAME}" is not ready, so macOS will ask for the permissions again.`);
    return '-';
  }
}

// The app downloads its extensions from their repo. With a clone of it next to this repo
// (../mini-office-extensions), the test uses that one: no network, and unpushed changes count
// once committed.
function extensionsRepoEnv() {
  if (process.env.MINI_OFFICE_EXTENSIONS_REPO) return {};
  const local = path.join(__dirname, '..', '..', 'mini-office-extensions');
  return fs.existsSync(path.join(local, '.git')) ? { MINI_OFFICE_EXTENSIONS_REPO: local } : {};
}

const smokeLine = (out) => String(out || '').split('\n').find((l) => l.startsWith('SMOKE '));

function smokeTest(appPath) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'mini-office-smoke-'));
  const bin = MAC ? path.join(appPath, 'Contents', 'MacOS', 'Mini Office') : path.join(appPath, LINUX_BIN);
  // Linux: o chrome-sandbox do build ainda não é do root (e o Ubuntu 24.04+ bloqueia o sandbox
  // sem um perfil do AppArmor). O teste só abre o app num perfil temporário e fecha, então roda
  // sem sandbox; o app instalado usa o sandbox (ver scripts/linux/install.sh).
  const args = MAC ? [] : ['--no-sandbox'];
  try {
    const out = execFileSync(bin, args, {
      env: { ...process.env, MINI_OFFICE_SMOKE: profile, ...extensionsRepoEnv() },
      encoding: 'utf8',
      timeout: 120000,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (smokeLine(out) !== 'SMOKE OK') throw new Error(smokeLine(out) || `sem resposta do app:\n${out}`);
  } catch (err) {
    // The app exits with 1 when the test fails: the reason is in what it printed.
    throw smokeLine(err.stdout) ? new Error(smokeLine(err.stdout)) : err;
  } finally {
    fs.rmSync(profile, { recursive: true, force: true });
  }
}

(async () => {
  const { packager } = await import('@electron/packager');
  const [appDir] = await packager({
    dir: root,
    name: 'Mini Office',
    platform: MAC ? 'darwin' : 'linux',
    arch: MAC ? 'arm64' : process.arch,
    out: path.join(root, 'dist'),
    overwrite: true,
    icon: path.join(root, 'build', MAC ? 'icon.icns' : 'icon.png'),
    appBundleId: 'com.leandro.mini-office',
    ...(MAC ? {} : { executableName: LINUX_BIN }),
    electronVersion,
    asar: { unpackDir: 'node_modules/node-pty' },
    ignore: [/^\/dist/, /^\/docs/, /^\/design/, /^\/vendor/, /^\/scripts/, /^\/test/, /^\/site/, /^\/\.github/, /^\/README\.md$/],
    afterCopy: [prepare],
  });
  const appPath = MAC ? path.join(appDir, 'Mini Office.app') : appDir;

  if (PRODUCTION)
    // No Mac os Fuses vão no .app; no Linux, direto no executável.
    await flipFuses(MAC ? appPath : path.join(appPath, LINUX_BIN), {
      version: FuseVersion.V1,
      resetAdHocDarwinSignature: MAC,
      [FuseV1Options.RunAsNode]: false,
      [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
      [FuseV1Options.EnableNodeCliInspectArguments]: false,
      [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
      [FuseV1Options.OnlyLoadAppFromAsar]: true,
      [FuseV1Options.EnableCookieEncryption]: true,
    });

  // Signs the whole bundle: Apple Silicon doesnt open an unsigned binary. Linux has no app signing.
  if (MAC) {
    execFileSync('codesign', ['--force', '--deep', '--sign', signingIdentity(), appPath], { stdio: 'inherit' });
    execFileSync('codesign', ['--verify', '--deep', '--strict', appPath], { stdio: 'inherit' });
  }

  const skipSmoke = process.env.MINI_OFFICE_SKIP_SMOKE === '1';
  if (!skipSmoke) smokeTest(appPath);
  const kind = PRODUCTION ? 'produção: protegido, Fuses ligados' : 'dev: sem proteção, interface do celular lida do repositório';
  console.log(`OK: ${path.relative(root, appPath)} (${kind}, ${skipSmoke ? 'opening test skipped' : 'teste de abertura passou'})`);
})().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
