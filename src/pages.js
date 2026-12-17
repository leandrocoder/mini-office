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

// ---------- For a window in a browser ----------
// There is no artifact:// there. The page goes as one text, with the files next to it inside, and
// runs in a frame without this origin's access (src/remote/desktop/view.html). What its scripts
// fetch by a relative address is asked to the window (PAGE_SCRIPT).

const MAX_INLINE = 24 * 1024 * 1024;
const MIME = {
  '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.csv': 'text/csv', '.txt': 'text/plain', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.mp4': 'video/mp4', '.webm': 'video/webm', '.pdf': 'application/pdf',
};

const PAGE_SCRIPT = `<script>(()=>{const rel=(u)=>{u=String(u);return u&&!/^(?:[a-z][\\w+.-]*:|\\/\\/|#)/i.test(u)};let n=0;const wait=new Map();addEventListener('message',(e)=>{const m=e.data;if(e.source!==parent||!m||m.type!=='page-file')return;const w=wait.get(m.id);wait.delete(m.id);w&&w(m)});const ask=(path)=>new Promise((r)=>{wait.set(++n,r);parent.postMessage({type:'page-file',id:n,path},'*')});const real=window.fetch;window.fetch=(input,init)=>{const u=typeof input==='string'?input:input&&input.url;if(typeof input!=='string'||!rel(u))return real(input,init);return ask(u).then((m)=>m.body?new Response(m.body,{headers:{'Content-Type':m.mime}}):new Response('Not found',{status:404}))};document.addEventListener('click',(e)=>{const a=e.target.closest&&e.target.closest('a[href]');if(!a||e.defaultPrevented)return;const h=a.getAttribute('href').trim();if(!rel(h))return;e.preventDefault();parent.postMessage({type:'page-open',path:h},'*')})})();</script>`;

// The file a page's address points to, only inside the folders that were opened.
function nextTo(file, ref) {
  const clean = String(ref).trim().split(/[?#]/)[0];
  if (!clean || /^(?:[a-z][\w+.-]*:|\/\/)/i.test(clean)) return null;
  let rel;
  try {
    rel = decodeURIComponent(clean);
  } catch {
    return null;
  }
  const target = path.resolve(path.dirname(file), rel);
  return isAllowed(target) && fs.statSync(target, { throwIfNoEntry: false })?.isFile() ? target : null;
}

const mimeOf = (file) => MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';

function inline(url) {
  const file = fromUrl(url);
  if (!file || !isAllowed(path.resolve(file)) || !HTML_RE.test(file)) return { error: 'notFound' };
  let html;
  try {
    html = fs.readFileSync(file, 'utf8');
  } catch {
    return { error: 'notFound' };
  }
  let left = MAX_INLINE;
  const data = (target, body = null) => {
    const buf = body ?? fs.readFileSync(target);
    if (buf.length > left) return null;
    left -= buf.length;
    return `data:${mimeOf(target)};base64,${buf.toString('base64')}`;
  };
  // A style sheet's own url(...) and @import are relative to it.
  const css = (text, from, depth = 0) =>
    text.replace(/url\(\s*(["']?)([^"')]+)\1\s*\)|@import\s+(["'])([^"']+)\3/g, (all, _q, u, _q2, imported) => {
      const target = nextTo(from, u || imported);
      if (!target || depth > 4) return all;
      const body = /\.css$/i.test(target) ? Buffer.from(css(fs.readFileSync(target, 'utf8'), target, depth + 1)) : null;
      const uri = data(target, body);
      return uri ? (imported ? `@import "${uri}"` : `url("${uri}")`) : all;
    });
  const attr = (tag, name, target, body) => {
    const uri = target && data(target, body);
    return uri ? tag.replace(new RegExp(`(\\s${name}\\s*=\\s*)(?:"[^"]*"|'[^']*'|[^\\s>]+)`, 'i'), (_m, head) => `${head}"${uri}"`) : tag;
  };
  const valueOf = (tag, name) => {
    const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'));
    return m ? (m[1] ?? m[2] ?? m[3]) : null;
  };
  html = html
    .replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi, (_m, a, text, b) => a + css(text, file) + b)
    .replace(/<link\b[^>]*>/gi, (tag) => {
      const target = nextTo(file, valueOf(tag, 'href') || '');
      if (!target) return tag;
      return attr(tag, 'href', target, /\.css$/i.test(target) ? Buffer.from(css(fs.readFileSync(target, 'utf8'), target)) : null);
    })
    .replace(/<(?:script|img|source|audio|video|embed)\b[^>]*>/gi, (tag) => {
      const out = attr(tag, 'src', nextTo(file, valueOf(tag, 'src') || ''));
      return /^<video/i.test(tag) ? attr(out, 'poster', nextTo(file, valueOf(tag, 'poster') || '')) : out;
    });
  // First thing in the page, so its own scripts already find it; the doctype stays on top.
  const at = html.match(/^\s*(?:<!--[\s\S]*?-->\s*)*(?:<!doctype[^>]*>)?/i)[0].length;
  return { html: html.slice(0, at) + PAGE_SCRIPT + withLinkScript(html.slice(at)), name: path.basename(file) };
}

// A file by its relative address: { url } of another page, or its bytes.
function fileNextTo(url, rel) {
  const file = fromUrl(url);
  const target = file && isAllowed(path.resolve(file)) && nextTo(file, rel);
  if (!target) return { error: 'notFound' };
  if (fs.statSync(target).size > MAX_INLINE) return { error: 'tooBig' };
  return { url: toUrl(target), page: HTML_RE.test(target), mime: mimeOf(target), body: fs.readFileSync(target) };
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

module.exports = { SCHEME, withLinkScript, registerScheme, handleProtocol, resolvePage, allow, watch, unwatch, toUrl, fromUrl, inline, fileNextTo };
