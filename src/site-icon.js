// The icon of a site, for an office: reads the page, tries the icons it declares and then
// /favicon.ico. An address that is an image itself is used as it is. The window turns the result
// into a small PNG (renderer.js, "Office icon"). No Electron here, so it can be tested.

const PAGE_MAX = 1024 * 1024; // the icons are in the <head>: the rest of a big page is not read
const ICON_MAX = 2 * 1024 * 1024;
const TIMEOUT_MS = 10000;
const TOTAL_MS = 25000;
const MAX_LINKS = 5; // tried before /favicon.ico
const GOOD_SIZE = 96; // what the window keeps

// "github.com" -> "https://github.com/". Only http(s); null for anything else.
function siteUrl(input) {
  const text = String(input || '').trim();
  if (!text || /\s/.test(text)) return null;
  const local = /^(localhost|127\.|\[::1\])/i.test(text);
  try {
    const url = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(text) ? text : `${local ? 'http' : 'https'}://${text}`);
    return /^https?:$/.test(url.protocol) && url.hostname ? url.href : null;
  } catch {
    return null;
  }
}

// The type by the content: servers often send an HTML page or a wrong type for a missing icon.
function imageType(buf) {
  const hex = buf.subarray(0, 4).toString('hex');
  if (hex === '89504e47') return 'image/png';
  if (hex.startsWith('ffd8ff')) return 'image/jpeg';
  if (hex === '47494638') return 'image/gif';
  if (hex === '00000100') return 'image/x-icon';
  if (hex === '52494646' && buf.subarray(8, 12).toString() === 'WEBP') return 'image/webp';
  if (buf.subarray(4, 12).toString() === 'ftypavif') return 'image/avif';
  const text = buf.subarray(0, 2048).toString('utf8').replace(/^\uFEFF/, '').trimStart();
  if (/^(<\?xml|<!--|<!doctype svg|<svg)/i.test(text) && /<svg[\s>]/i.test(text)) return 'image/svg+xml';
  return null;
}

const decode = (s) => s.replace(/&amp;/gi, '&').replace(/&quot;/gi, '"').replace(/&#x2f;/gi, '/').replace(/&#0?39;/g, "'");

function attrs(tag) {
  const out = {};
  for (const m of tag.matchAll(/([a-z][\w-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi)) out[m[1].toLowerCase()] ??= decode(m[2] ?? m[3] ?? m[4] ?? '');
  return out;
}

// Icon addresses a page declares, best first: SVG, then the smallest that is big enough, then the
// biggest of the small ones. /favicon.ico comes last.
function iconLinks(html, pageUrl) {
  const clean = html.replace(/<!--[\s\S]*?-->/g, '');
  let base = pageUrl;
  try {
    base = new URL(attrs(clean.match(/<base\b[^>]*>/i)?.[0] || '').href || '', pageUrl).href;
  } catch {}
  const found = [];
  for (const [tag] of clean.matchAll(/<link\b(?:"[^"]*"|'[^']*'|[^'">])*>/gi)) {
    const a = attrs(tag);
    const rel = (a.rel || '').toLowerCase().split(/\s+/);
    const apple = rel.some((r) => r.startsWith('apple-touch-icon'));
    if (!a.href || !(rel.includes('icon') || apple)) continue;
    let url;
    try {
      url = new URL(a.href, base);
    } catch {
      continue;
    }
    if (!/^(https?|data):$/.test(url.protocol)) continue;
    const svg = a.type === 'image/svg+xml' || /\.svg$/i.test(url.pathname);
    const size = Math.max(0, ...[...(a.sizes || '').matchAll(/(\d+)x\d+/gi)].map((m) => Number(m[1]))) || (apple ? 180 : 32);
    found.push({ url: url.href, score: svg ? 1e6 : size >= GOOD_SIZE ? 1e5 - size : size });
  }
  found.sort((x, y) => y.score - x.score);
  return [...new Set([...found.slice(0, MAX_LINKS).map((f) => f.url), new URL('/favicon.ico', pageUrl).href])];
}

// Reads up to max bytes. cut: keep what was read; otherwise a bigger answer is refused (null).
async function readBody(res, max, cut) {
  const chunks = [];
  let size = 0;
  if (!res.body) return Buffer.alloc(0);
  for await (const chunk of res.body) {
    chunks.push(Buffer.from(chunk));
    size += chunk.length;
    if (size > max) {
      if (!cut) return null;
      break;
    }
  }
  return Buffer.concat(chunks).subarray(0, max);
}

const dataUrl = (type, buf) => `data:${type};base64,${buf.toString('base64')}`;

// -> { icon: data URL, url } or { error: 'badUrl' | 'unreachable' | 'noIcon' }
async function fetchSiteIcon(input, { fetchFn = fetch, timeout = TIMEOUT_MS, total = TOTAL_MS } = {}) {
  const url = siteUrl(input);
  if (!url) return { error: 'badUrl' };
  const all = AbortSignal.timeout(total);
  const get = (address) => fetchFn(address, { redirect: 'follow', credentials: 'omit', signal: AbortSignal.any([all, AbortSignal.timeout(timeout)]) });

  let html = '';
  let pageUrl = url;
  try {
    const res = await get(url);
    pageUrl = res.url || url;
    const body = await readBody(res, ICON_MAX, true);
    const type = res.ok && imageType(body);
    if (type) return { icon: dataUrl(type, body), url };
    // An error page (a login, a bot check) may still declare the icon.
    html = body.subarray(0, PAGE_MAX).toString('utf8');
  } catch {
    return { error: 'unreachable' };
  }
  for (const address of iconLinks(html, pageUrl)) {
    try {
      const res = await get(address);
      const body = res.ok ? await readBody(res, ICON_MAX, false) : null;
      const type = body && imageType(body);
      if (type) return { icon: dataUrl(type, body), url };
    } catch {}
  }
  return { error: 'noIcon' };
}

// What an office may keep: the small PNG the window made.
const ICON_DATA_MAX = 200 * 1024;
const cleanIcon = (icon) => (typeof icon === 'string' && icon.length <= ICON_DATA_MAX && /^data:image\/png;base64,[A-Za-z0-9+/]+=*$/.test(icon) ? icon : null);

module.exports = { fetchSiteIcon, siteUrl, iconLinks, imageType, cleanIcon };
