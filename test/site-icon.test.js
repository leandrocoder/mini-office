const test = require('node:test');
const assert = require('node:assert');
const { fetchSiteIcon, siteUrl, iconLinks, imageType, cleanIcon } = require('../src/site-icon');

const PNG = Buffer.from('89504e470d0a1a0a00000000', 'hex');
const ICO = Buffer.from('000001000100000000000000', 'hex');
// A fake web: { url: body | [status, body] }.
const web = (pages, asked = []) => async (url) => {
  asked.push(url);
  if (!(url in pages)) return new Response('missing', { status: 404 });
  const [status, body] = Array.isArray(pages[url]) ? pages[url] : [200, pages[url]];
  return new Response(body, { status });
};

test('the address can come without https, and only http(s) is used', () => {
  assert.equal(siteUrl(' github.com '), 'https://github.com/');
  assert.equal(siteUrl('localhost:3000/x'), 'http://localhost:3000/x');
  assert.equal(siteUrl('http://a.com'), 'http://a.com/');
  for (const bad of ['', 'two words', 'file:///etc/passwd', 'javascript:alert(1)', null]) assert.equal(siteUrl(bad), null, String(bad));
});

test('icons of the page come best first, and /favicon.ico last', () => {
  const html = `<!-- <link rel="icon" href="/old.png"> --><link rel="stylesheet" href="a.css">
    <link rel="shortcut icon" href="small.png" sizes="16x16"><link sizes=192x192 rel=icon href=/big.png>
    <link rel="apple-touch-icon" href="//cdn.com/apple.png?a=1&amp;b=2"><link rel="icon" href="/v.svg"><link rel="icon" href="file:///x.png">`;
  assert.deepEqual(iconLinks(html, 'https://a.com/dir/page'), [
    'https://a.com/v.svg', 'https://cdn.com/apple.png?a=1&b=2', 'https://a.com/big.png', 'https://a.com/dir/small.png', 'https://a.com/favicon.ico',
  ]);
  assert.equal(iconLinks('<base href="https://b.com/x/"><link rel=icon href=i.png>', 'https://a.com/')[0], 'https://b.com/x/i.png');
});

test('the type comes from the content', () => {
  assert.equal(imageType(PNG), 'image/png');
  assert.equal(imageType(ICO), 'image/x-icon');
  assert.equal(imageType(Buffer.from('<?xml version="1.0"?>\n<svg xmlns="x"/>')), 'image/svg+xml');
  assert.equal(imageType(Buffer.from('<!doctype html><svg></svg>')), null);
  assert.equal(imageType(Buffer.alloc(0)), null);
});

test('gets the declared icon, skipping one that is missing or is a page', async () => {
  const fetchFn = web({ 'https://a.com/': '<link rel=icon href=/v.svg><link rel=icon href=/gone.png>', 'https://a.com/v.svg': '<html>oops</html>', 'https://a.com/favicon.ico': ICO });
  assert.deepEqual(await fetchSiteIcon('a.com', { fetchFn }), { icon: `data:image/x-icon;base64,${ICO.toString('base64')}`, url: 'https://a.com/' });
});

test('an image address is used as it is, and an error page can still have the icon', async () => {
  const asked = [];
  assert.match((await fetchSiteIcon('a.com/i.png', { fetchFn: web({ 'https://a.com/i.png': PNG }, asked) })).icon, /^data:image\/png/);
  assert.equal(asked.length, 1);
  assert.ok((await fetchSiteIcon('a.com', { fetchFn: web({ 'https://a.com/': [403, '<link rel=icon href=/i.png>'], 'https://a.com/i.png': PNG }) })).icon);
});

test('says why there is no icon', async () => {
  assert.deepEqual(await fetchSiteIcon('file:///x'), { error: 'badUrl' });
  assert.deepEqual(await fetchSiteIcon('a.com', { fetchFn: web({ 'https://a.com/': 'hi' }) }), { error: 'noIcon' });
  assert.deepEqual(await fetchSiteIcon('a.com', { fetchFn: async () => { throw new Error('offline'); } }), { error: 'unreachable' });
  assert.deepEqual(await fetchSiteIcon('a.com', { fetchFn: web({ 'https://a.com/': 'hi', 'https://a.com/favicon.ico': Buffer.concat([ICO, Buffer.alloc(3e6)]) }) }), { error: 'noIcon' });
});

test('an office keeps only a small PNG', () => {
  const ok = `data:image/png;base64,${PNG.toString('base64')}`;
  assert.equal(cleanIcon(ok), ok);
  for (const bad of [null, 'https://a.com/i.png', 'data:image/svg+xml;base64,AAAA', `${ok}" onerror="x`, `data:image/png;base64,${'A'.repeat(300000)}`]) assert.equal(cleanIcon(bad), null);
});
