// Gera o Mini Office.app em dist/ (no Linux, a pasta dist/Mini Office-linux-<arch>/ com o
// executável mini-office). Com --production, o código vai protegido:
// - processo principal (src/*.js) compilado em bytecode V8, sem o código-fonte;
// - renderer, preloads e a janela do celular ofuscados;
// - Electron Fuses: sem rodar como Node, sem NODE_OPTIONS nem --inspect, e o app só abre
//   se o app.asar estiver intacto (o digest dele vai no binário);
// - signed at the end with a local self-signed certificate (no Developer ID yet).
// Sem --production (build de dev) nada disso, a não ser a assinatura: o app lê a interface do
// celular direto do src/remote/ui do repositório (ver dev.json abaixo e src/remote-ui.js).
// Depois confere o app abrindo ele num perfil temporário (MINI_OFFICE_SMOKE).
// MINI_OFFICE_SKIP_SMOKE=1 skips that check: update.sh sets it, so an update doesnt run the UI
// test on the machine of whoever is updating (the test is for whoever changes the code).
// Uso: npm run package (dev) ou npm run package:production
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

// Arquivos que rodam no navegador (renderer, preloads, janela invisível do celular).
const OBFUSCATE = ['src/preload.js', 'src/renderer/renderer.js', 'src/renderer/office-room.js', 'src/renderer/office-hub.js', 'src/renderer/extensions.js', 'src/renderer/extension-store.js', 'src/remote-host/host.js', 'src/remote-host/preload.js', 'src/remote/rtc.js', 'src/remote/ui/app.js'];
// Da página do celular, o app usa o rtc.js e a interface (src/remote/ui, que o celular
// baixa do Mac). O carregador fica no GitHub Pages.
const DROP = [
  'src/remote/index.html',
  'src/remote/loader.js',
  'src/remote/loader.css',
  'src/remote/manifest.webmanifest',
  'src/remote/sw.js',
  'src/remote/view.html',
  'src/remote/icon-192.png',
  'src/remote/icon-512.png',
];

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

// Hora e commit do build, mostrados no fim da página do celular (ver src/remote-ui.js).
function writeUiBuild(file) {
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
  for (const f of DROP) fs.rmSync(at(f), { force: true });
  writeUiBuild(at('src/remote/ui/build.json'));
  // Where the app was built from: "Update available" runs update.sh in this repo (src/main.js).
  fs.writeFileSync(at('source.json'), JSON.stringify({ repo: root, production: PRODUCTION }));
  if (!PRODUCTION) {
    // Build de dev: diz ao app onde fica o repositório (só o build de dev tem este arquivo).
    fs.writeFileSync(at('dev.json'), JSON.stringify({ uiDir: path.join(root, 'src', 'remote', 'ui') }));
    return;
  }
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
    const line = out.split('\n').find((l) => l.startsWith('SMOKE '));
    if (line !== 'SMOKE OK') throw new Error(line || `sem resposta do app:\n${out}`);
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
    ignore: [/^\/dist/, /^\/docs/, /^\/vendor/, /^\/scripts/, /^\/test/, /^\/site/, /^\/\.github/, /^\/README\.md$/],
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
