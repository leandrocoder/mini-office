const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const esbuild = require('esbuild');

// The notes renderer is an ES module bundled into the editor: bundle it alone for node.
const out = esbuild.buildSync({
  entryPoints: [path.join(__dirname, '../vendor/notes-editor/render.js')],
  bundle: true,
  format: 'cjs',
  platform: 'node',
  write: false,
  logLevel: 'silent',
});
const mod = { exports: {} };
new Function('module', 'exports', 'require', out.outputFiles[0].text)(mod, mod.exports, require);
const { render } = mod.exports;

test('renders headings, emphasis, code and lists', () => {
  const html = render('# Title\n\nSome **bold**, *em*, ~~old~~ and `code`.\n\n- a\n- b\n\n3. x\n4. y');
  assert.match(html, /<h1>Title<\/h1>/);
  assert.match(html, /<strong>bold<\/strong>, <em>em<\/em>, <del>old<\/del> and <code>code<\/code>/);
  assert.match(html, /<ul><li><p>a<\/p><\/li>\n<li><p>b<\/p><\/li><\/ul>/);
  assert.match(html, /<ol start="3">/);
});

test('renders tables with alignment', () => {
  const html = render('| a | b | c |\n|:--|:-:|--:|\n| 1 | **2** |\n');
  assert.match(html, /<th style="text-align:left">a<\/th><th style="text-align:center">b<\/th><th style="text-align:right">c<\/th>/);
  assert.match(html, /<td style="text-align:left">1<\/td><td style="text-align:center"><strong>2<\/strong><\/td><td style="text-align:right"><\/td>/);
});

test('renders task lists, quotes, fenced code and rules', () => {
  const html = render('- [x] done\n- [ ] todo\n\n> quote\n\n```js\nlet a = 1 < 2;\n```\n\n---');
  assert.match(html, /<input type="checkbox" disabled checked> done/);
  assert.match(html, /<input type="checkbox" disabled> todo/);
  assert.match(html, /<blockquote><p>quote<\/p><\/blockquote>/);
  assert.match(html, /<pre data-lang="js"><code>let a = 1 &lt; 2;<\/code><\/pre>/);
  assert.match(html, /<hr>/);
});

test('keeps only safe links and shows raw HTML as text', () => {
  const html = render('[ok](https://a.b "T") [bad](javascript:alert(1)) https://x.y <img src=x onerror=alert(1)> <script>x</script>');
  assert.match(html, /<a href="https:\/\/a.b" title="T">ok<\/a>/);
  assert.doesNotMatch(html, /javascript:/);
  assert.match(html, /<a href="https:\/\/x.y">https:\/\/x.y<\/a>/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.doesNotMatch(html, /<img|<script/);
});

test('empty text renders nothing', () => {
  assert.equal(render(''), '');
  assert.equal(render(null), '');
});
