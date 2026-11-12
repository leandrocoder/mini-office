// Interface da página do celular servida pelo Mac. O carregador no GitHub Pages
// (src/remote/loader.js) conecta e pede /api/ui com o hash da interface que já tem; se for
// a mesma, volta só o hash, senão volta tudo. Assim o celular usa sempre a interface do app
// que está rodando aqui.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// Carregador mais velho que ainda entende o MoLoader desta interface (ver LOADER_VERSION).
const MIN_LOADER = 1;

const UI_DIR = path.join(__dirname, 'remote', 'ui');
const AVATAR = path.join(__dirname, 'renderer', 'vendor', 'habblaud-avatar.js');

const read = (file) => fs.readFileSync(file, 'utf8');

// build.json é escrito por scripts/package.js no app empacotado ({ at, commit }).
function readBuild(dir) {
  try {
    const b = JSON.parse(read(path.join(dir, 'build.json')));
    return { at: String(b.at || ''), commit: String(b.commit || '') };
  } catch {
    return null;
  }
}

function createRemoteUi({ dir = UI_DIR, avatar = AVATAR } = {}) {
  let cached = null; // { key, value }: relê só se algum arquivo mudou (em dev)

  function bundle() {
    const files = [path.join(dir, 'index.html'), path.join(dir, 'styles.css'), avatar, path.join(dir, 'app.js')];
    const mtime = (f) => fs.statSync(f, { throwIfNoEntry: false })?.mtimeMs ?? 0;
    const key = [...files, path.join(dir, 'build.json')].map((f) => `${f}:${mtime(f)}`).join('|');
    if (cached?.key === key) return cached.value;
    const [html, css, avatarJs, appJs] = files.map(read);
    const value = { files: { html, css, js: [avatarJs, appJs] }, build: readBuild(dir) };
    value.hash = crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 24);
    cached = { key, value };
    return value;
  }

  // body: { have: hash guardado no celular, loader: versão do carregador }.
  function get(body = {}) {
    if (!(Number(body.loader) >= MIN_LOADER)) return { error: 'loaderOld' };
    const b = bundle();
    if (body.have === b.hash) return { hash: b.hash, build: b.build };
    return { hash: b.hash, build: b.build, files: b.files };
  }

  return { get };
}

module.exports = { createRemoteUi, MIN_LOADER };
