const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const pages = require('../src/pages');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mo-pages-'));
const file = path.join(dir, 'report name.html');
fs.writeFileSync(file, '<h1>ok</h1>');
fs.writeFileSync(path.join(dir, 'notes.txt'), 'x');

test('resolvePage resolves relative, ~ and file:// paths', () => {
  assert.strictEqual(pages.resolvePage('report name.html', dir, os.homedir()), file);
  assert.strictEqual(pages.resolvePage(`file://${encodeURI(file)}`, '/', os.homedir()), file);
  const home = path.dirname(dir);
  assert.strictEqual(pages.resolvePage(`~/${path.basename(dir)}/report name.html`, '/', home), file);
});

test('resolvePage rejects missing and non-html files', () => {
  assert.throws(() => pages.resolvePage('notes.txt', dir, os.homedir()), /not an \.html/);
  assert.throws(() => pages.resolvePage('missing.html', dir, os.homedir()), /not found/);
  assert.throws(() => pages.resolvePage('', dir, os.homedir()), /Pass the path/);
});

test('toUrl and fromUrl round-trip', () => {
  const url = pages.toUrl(file);
  assert.match(url, /^artifact:\/\/local\//);
  assert.strictEqual(pages.fromUrl(url), file);
  assert.strictEqual(pages.fromUrl('https://example.com/a.html'), null);
});

test('injected script opens absolute http(s) links outside and leaves relative ones alone', () => {
  const html = pages.withLinkScript('<a href="x.html">x</a>');
  assert.ok(html.startsWith('<a href="x.html">x</a><script>'));
  const code = html.match(/<script>([\s\S]*)<\/script>$/)[1];
  const listeners = {};
  const opened = [];
  const ctx = {
    document: { addEventListener: (type, fn) => (listeners[type] = fn) },
    window: { open: (url) => opened.push(url) },
  };
  require('vm').runInNewContext(code, ctx);
  const click = (href, type = 'click', button = 0) => {
    const a = { href, getAttribute: () => href };
    const e = { type, button, defaultPrevented: false, target: { closest: () => a }, preventDefault() { this.defaultPrevented = true; } };
    listeners[type](e);
    return e.defaultPrevented;
  };
  assert.strictEqual(click('https://example.com'), true);
  assert.strictEqual(click(' HTTP://example.com/a'), true);
  assert.strictEqual(click('other.html'), false);
  assert.strictEqual(click('#top'), false);
  assert.strictEqual(click('mailto:a@b.c'), false);
  assert.strictEqual(click('https://example.com/mid', 'auxclick', 1), true);
  assert.strictEqual(click('https://example.com/right', 'auxclick', 2), false);
  assert.deepStrictEqual(opened, ['https://example.com', ' HTTP://example.com/a', 'https://example.com/mid']);
});
