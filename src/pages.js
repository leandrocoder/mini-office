// Páginas HTML locais que os agentes abrem no painel da direita.
// Os arquivos saem pelo protocolo artifact:// (só de pastas liberadas ao abrir uma página)
// e a interface mostra num iframe isolado, sem acesso ao window.api do app.
const fs = require('fs');
const path = require('path');
const { pathToFileURL, fileURLToPath } = require('url');

const SCHEME = 'artifact';
const HOST = 'local';
const HTML_RE = /\.html?$/i;

const allowedDirs = new Set();
const watchers = new Map(); // agentId -> { file, watcher, timer }

// Vai no fim de toda página HTML servida: clique num link http(s) absoluto abre no
// navegador externo (window.open cai no setWindowOpenHandler do main, que nega e
// chama shell.openExternal). Pega também target="_top"/"_parent", que o sandbox do
// iframe bloquearia sem avisar ninguém. Links relativos continuam no painel.
const LINK_SCRIPT = `<script>(()=>{const open=(e)=>{if(e.defaultPrevented||(e.type==='auxclick'&&e.button!==1))return;const a=e.target&&e.target.closest&&e.target.closest('a[href]');if(!a||!/^https?:\\/\\//i.test(a.getAttribute('href').trim()))return;e.preventDefault();window.open(a.href,'_blank','noopener');};document.addEventListener('click',open);document.addEventListener('auxclick',open);})();</script>`;

const withLinkScript = (html) => html + LINK_SCRIPT;

// Precisa rodar antes do app.whenReady.
function registerScheme(protocol) {
  protocol.registerSchemesAsPrivileged([
    { scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
  ]);
}

const toUrl = (file) => `${SCHEME}://${HOST}${pathToFileURL(file).pathname}`;

function fromUrl(url) {
  const u = new URL(url);
  if (u.protocol !== `${SCHEME}:` || u.host !== HOST) return null;
  return fileURLToPath(`file://${u.pathname}`);
}

const inside = (file, dir) => file === dir || file.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);
const isAllowed = (file) => [...allowedDirs].some((dir) => inside(file, dir));

function handleProtocol(protocol, net) {
  protocol.handle(SCHEME, async (req) => {
    let file;
    try {
      file = fromUrl(req.url);
    } catch {
      file = null;
    }
    if (!file || !isAllowed(path.resolve(file))) return new Response('Not found', { status: 404 });
    try {
      const res = await net.fetch(pathToFileURL(file).href);
      // Sem cache: o agente reescreve o arquivo e o painel recarrega.
      const headers = new Headers(res.headers);
      headers.set('Cache-Control', 'no-store');
      // Sem charset, o Chromium lê como Latin-1 e os acentos quebram (o <meta charset> da página ainda vale).
      if (HTML_RE.test(file)) {
        headers.set('Content-Type', 'text/html; charset=utf-8');
        headers.delete('Content-Length');
        return new Response(withLinkScript(await res.text()), { status: res.status, headers });
      }
      return new Response(res.body, { status: res.status, headers });
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });
}

// Resolve o caminho que o agente passou (relativo à pasta dele, ~ ou file://).
// Devolve o caminho absoluto, ou lança um erro com o motivo.
function resolvePage(input, cwd, home) {
  let raw = String(input || '').trim();
  if (!raw) throw new Error('Pass the path of a local .html file.');
  if (/^file:\/\//i.test(raw)) raw = fileURLToPath(raw);
  else if (raw === '~' || raw.startsWith('~/')) raw = path.join(home, raw.slice(1));
  const file = path.resolve(cwd || home, raw);
  if (!HTML_RE.test(file)) throw new Error(`"${raw}" is not an .html file.`);
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) throw new Error(`File not found: ${file}`);
  return file;
}

// Libera a pasta da página (CSS, JS e imagens ao lado dela também carregam).
function allow(file) {
  allowedDirs.add(path.dirname(file));
  return toUrl(file);
}

// Avisa (com debounce) quando algo muda na pasta da página aberta por um agente.
function watch(agentId, file, onChange) {
  unwatch(agentId);
  let watcher;
  try {
    watcher = fs.watch(path.dirname(file), () => {
      const entry = watchers.get(agentId);
      if (!entry) return;
      clearTimeout(entry.timer);
      entry.timer = setTimeout(() => onChange(agentId), 250);
    });
  } catch {
    return;
  }
  watcher.on('error', () => unwatch(agentId));
  watchers.set(agentId, { file, watcher, timer: null });
}

function unwatch(agentId) {
  const entry = watchers.get(agentId);
  if (!entry) return;
  clearTimeout(entry.timer);
  entry.watcher.close();
  watchers.delete(agentId);
}

module.exports = { SCHEME, withLinkScript, registerScheme, handleProtocol, resolvePage, allow, watch, unwatch, toUrl, fromUrl };
