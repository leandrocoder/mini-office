// Monta o site do GitHub Pages em site/: a página de apresentação (docs/) na raiz e a
// página do celular em app/. Uso: npm run build:site (o workflow do Pages roda o mesmo).
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const out = path.join(root, 'site');
const app = path.join(out, 'app');

fs.rmSync(out, { recursive: true, force: true });
fs.cpSync(path.join(root, 'docs'), out, { recursive: true });
fs.mkdirSync(app, { recursive: true });

// Only the loader: the phone gets the UI from the computer after connecting (the Remote extension).
const files = {
  'index.html': 'src/remote/index.html',
  'loader.js': 'src/remote/loader.js',
  'loader.css': 'src/remote/loader.css',
  'rtc.js': 'src/remote/rtc.js',
  'manifest.webmanifest': 'src/remote/manifest.webmanifest',
  'sw.js': 'src/remote/sw.js',
  'view.html': 'src/remote/view.html',
  'icon-192.png': 'src/remote/icon-192.png',
  'icon-512.png': 'src/remote/icon-512.png',
  'icon.png': 'build/icon.png',
};
for (const [name, from] of Object.entries(files)) {
  const src = path.join(root, from);
  if (!fs.existsSync(src)) {
    console.error(`falta ${from}`);
    process.exit(1);
  }
  fs.copyFileSync(src, path.join(app, name));
}

// Desktop mode (the whole window in a browser): the same idea, the interface comes from the computer.
const desktop = path.join(out, 'desktop');
fs.mkdirSync(desktop, { recursive: true });
for (const name of ['index.html', 'loader.js', 'loader.css', 'sw.js']) fs.copyFileSync(path.join(root, 'src/remote/desktop', name), path.join(desktop, name));
for (const name of ['rtc.js', 'view.html', 'icon.png']) fs.copyFileSync(path.join(app, name), path.join(desktop, name));

// Hora e commit do build, mostrados nas telas do carregador.
const { execSync } = require('child_process');
let commit = '';
try {
  commit = execSync('git rev-parse --short HEAD', { cwd: root }).toString().trim();
} catch {}
for (const dir of [app, desktop]) {
  const file = path.join(dir, 'loader.js');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('__SITE_BUILD__', `${new Date().toISOString()}|${commit}`));
}

// version.json: the last commit on main. The desktop app checks it to show that there is an
// update (src/updates.js). A merged PR shows its title and branch.
function versionInfo() {
  const git = (args) => execSync(`git ${args}`, { cwd: root }).toString();
  const [hash, at, subject, ...body] = git('log -1 --format=%h%n%cI%n%s%n%b').split('\n');
  const info = { at, commit: hash, title: subject.trim(), branch: '', pr: null };
  const merge = subject.match(/^Merge pull request #(\d+) from ([^\s]+)/);
  const squash = subject.match(/^(.*) \(#(\d+)\)$/);
  if (merge) {
    info.pr = Number(merge[1]);
    info.branch = merge[2].replace(/^[^/]+\//, '');
    info.title = body.find((l) => l.trim())?.trim() || info.title;
  } else if (squash) {
    info.title = squash[1];
    info.pr = Number(squash[2]);
  }
  return info;
}
try {
  fs.writeFileSync(path.join(out, 'version.json'), JSON.stringify(versionInfo()));
} catch (err) {
  console.error('could not write version.json:', err.message);
  process.exit(1);
}

// O código da página do celular é público no Pages: vai ofuscado.
const JavaScriptObfuscator = require('javascript-obfuscator');
for (const file of [app, desktop].flatMap((dir) => ['loader.js', 'rtc.js'].map((name) => path.join(dir, name)))) {
  const code = fs.readFileSync(file, 'utf8');
  const out = JavaScriptObfuscator.obfuscate(code, {
    compact: true,
    target: 'browser',
    identifierNamesGenerator: 'hexadecimal',
    renameGlobals: false,
    stringArray: true,
    stringArrayEncoding: ['base64'],
    stringArrayThreshold: 0.75,
  });
  fs.writeFileSync(file, out.getObfuscatedCode());
}
console.log(`site montado em ${path.relative(root, out)}/`);
