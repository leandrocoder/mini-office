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

const files = {
  'index.html': 'src/remote/index.html',
  'app.js': 'src/remote/app.js',
  'rtc.js': 'src/remote/rtc.js',
  'styles.css': 'src/remote/styles.css',
  'manifest.webmanifest': 'src/remote/manifest.webmanifest',
  'sw.js': 'src/remote/sw.js',
  'icon-192.png': 'src/remote/icon-192.png',
  'icon-512.png': 'src/remote/icon-512.png',
  'avatar.js': 'src/renderer/vendor/habblaud-avatar.js',
  'icon.png': 'build/icon.png',
};
for (const [name, from] of Object.entries(files)) {
  const src = path.join(root, from);
  if (!fs.existsSync(src)) {
    console.error(`falta ${from}${name === 'avatar.js' ? ' (rode npm run build:avatar)' : ''}`);
    process.exit(1);
  }
  fs.copyFileSync(src, path.join(app, name));
}

// Hora e commit do build, mostrados no fim da página (ver buildStamp no app.js).
const { execSync } = require('child_process');
let commit = '';
try {
  commit = execSync('git rev-parse --short HEAD', { cwd: root }).toString().trim();
} catch {}
const appFile = path.join(app, 'app.js');
fs.writeFileSync(appFile, fs.readFileSync(appFile, 'utf8').replace('__SITE_BUILD__', `${new Date().toISOString()}|${commit}`));

// O código da página do celular é público no Pages: vai ofuscado.
const JavaScriptObfuscator = require('javascript-obfuscator');
for (const name of ['app.js', 'rtc.js']) {
  const file = path.join(app, name);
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
