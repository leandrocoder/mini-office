const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const Themes = require('../src/renderer/themes');

const lum = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

test('every theme has the same colors, all #rrggbb', () => {
  const keys = (o) => Object.keys(o).sort();
  for (const th of Themes.THEMES) {
    assert.deepEqual(keys(th.term), keys(Themes.get('dark').term), th.id);
    if (th.id !== 'dark') assert.deepEqual(keys(th.ui), keys(Themes.get('light').ui), th.id);
    for (const c of [...Object.values(th.ui), ...Object.values(th.term)]) assert.match(c, /^#[0-9a-f]{6}$/, th.id);
  }
});

test('the text of every theme can be read', () => {
  for (const { id, ui, term } of Themes.THEMES) {
    const least = (a, b, min, what) => assert.ok(contrast(a, b) >= min, `${id}: ${what} ${contrast(a, b).toFixed(2)} < ${min}`);
    for (const back of ['bg', 'sidebar', 'panel', 'raised'].filter((k) => ui[k])) {
      least(ui.text, ui[back], 6.5, `text on ${back}`);
      least(ui.muted, ui[back], 4, `muted on ${back}`);
    }
    least(ui.onAccent, ui.accent, 4.5, 'text on accent');
    least(ui.accent, ui.bg, 4, 'accent');
    least(ui.ok, ui.bg, 4, 'ok');
    for (const c of ['red', 'green', 'yellow', 'blue', 'magenta', 'cyan']) least(term[c], ui.bg, 4, c);
  }
});

test('the default theme is the one in styles.css', () => {
  const css = fs.readFileSync(path.join(__dirname, '../src/renderer/styles.css'), 'utf8');
  const { ui } = Themes.get('dark');
  for (const [name, value] of [['bg', ui.bg], ['sidebar-bg', ui.sidebar], ['border', ui.border], ['text', ui.text], ['muted', ui.muted], ['accent', ui.accent], ['ok', ui.ok]]) {
    assert.ok(css.includes(`--${name}: ${value};`), name);
  }
  assert.deepEqual(Themes.cssVars(Themes.get('dark')), {});
  // Every variable a theme changes has its default there (the --syn-* ones are only set by themes).
  const root = css.slice(0, css.indexOf('}'));
  for (const name of Object.keys(Themes.cssVars(Themes.get('light')))) if (!name.startsWith('--syn-')) assert.ok(root.includes(`${name}:`), name);
});

test('"system" follows the computer; an unknown theme is the default', () => {
  assert.equal(Themes.resolve('system', true).id, 'dark');
  assert.equal(Themes.resolve('system', false).id, 'light');
  assert.equal(Themes.resolve('nord', false).id, 'nord');
  assert.equal(Themes.resolve('gone', false).id, 'dark');
  assert.ok(Themes.has('system') && !Themes.has('gone'));
});

test('answers the color questions of the terminal', () => {
  const light = Themes.get('light');
  assert.equal(Themes.colorReply(light, 11, '?'), '\x1b]11;rgb:ffff/ffff/ffff\x1b\\');
  assert.equal(Themes.colorReply(light, 10, '?;?'), '\x1b]10;rgb:2a2a/2b2b/3030\x1b\\\x1b]11;rgb:ffff/ffff/ffff\x1b\\');
  assert.equal(Themes.colorReply(light, 11, 'rgb:00/00/00'), null); // sets a color: not a question
  assert.equal(Themes.changeReport(light), '\x1b[?997;2n');
});

test('the copy of the terminal answers and knows who follows the theme', async () => {
  const screens = require('../src/screens');
  const asked = [];
  screens.open('a', 80, 24, { onColorQuery: (code, data) => asked.push([code, data]) });
  screens.write('a', '\x1b]11;?\x1b\\\x1b[?20');
  screens.write('a', '31h');
  await screens.settled('a');
  assert.deepEqual(asked, [[11, '?']]);
  assert.equal(screens.followsTheme('a'), true);
  screens.write('a', '\x1b[?2031l');
  await screens.settled('a');
  assert.equal(screens.followsTheme('a'), false);
  screens.close('a');
  assert.equal(screens.followsTheme('a'), false);
});
