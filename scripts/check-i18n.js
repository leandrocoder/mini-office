// Confere os idiomas: todo src/locales/*.json tem as mesmas chaves do en.json
// (e um "_meta"), e toda chave usada no código existe no en.json.
// Uso: npm run check:i18n
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const dir = path.join(root, 'src', 'locales');

const locales = Object.fromEntries(
  fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => [path.basename(f, '.json'), JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))]),
);
const keysOf = (c) => new Set(Object.keys(c).filter((k) => k !== '_meta'));
const en = keysOf(locales.en || {});
const problems = [];

for (const [code, catalog] of Object.entries(locales)) {
  const keys = keysOf(catalog);
  const missing = [...en].filter((k) => !keys.has(k));
  const extra = [...keys].filter((k) => !en.has(k));
  if (!catalog._meta?.name) problems.push(`${code}.json: falta "_meta": { "name", "locale" }`);
  if (missing.length) problems.push(`${code}.json: faltam ${missing.join(', ')}`);
  if (extra.length) problems.push(`${code}.json: sobram ${extra.join(', ')}`);
}

// Chaves usadas no código: t('chave'), data-i18n*="chave" e as listas de regras.
function sources(d) {
  return fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(d, e.name);
    if (e.isDirectory()) return e.name === 'vendor' || e.name === 'locales' ? [] : sources(p);
    return /\.(js|html)$/.test(e.name) ? [p] : [];
  });
}
const patterns = [
  /\bt\(\s*'([\w.]+)'/g,
  /\bt\(\s*\w+ \? '([\w.]+)' : '([\w.]+)'/g,
  /data-i18n(?:-[a-z-]+)?="([\w.]+)"/g,
  /'((?:activity\.(?:bash|prompt)|avatar\.conflict)\.\w+)'/g,
  /title: '(news\.\w+)'/g,
];
const used = new Set();
for (const file of sources(path.join(root, 'src'))) {
  const text = fs.readFileSync(file, 'utf8');
  for (const re of patterns) for (const m of text.matchAll(re)) m.slice(1).forEach((k) => k && used.add(k));
}
const unknown = [...used].filter((k) => !en.has(k));
if (unknown.length) problems.push(`usadas no código e ausentes no en.json: ${unknown.join(', ')}`);

// Bundled extensions (extensions/<id>/locales): every language has the keys of its en.json,
// and every t('key') in the extension's code is in its en.json.
const extRoot = path.join(root, 'extensions');
for (const id of fs.existsSync(extRoot) ? fs.readdirSync(extRoot) : []) {
  const extDir = path.join(extRoot, id);
  const locDir = path.join(extDir, 'locales');
  if (!fs.existsSync(locDir)) continue;
  const cats = Object.fromEntries(
    fs
      .readdirSync(locDir)
      .filter((f) => f.endsWith('.json'))
      .map((f) => [path.basename(f, '.json'), JSON.parse(fs.readFileSync(path.join(locDir, f), 'utf8'))]),
  );
  const base = keysOf(cats.en || {});
  for (const [code, catalog] of Object.entries(cats)) {
    const keys = keysOf(catalog);
    const missing = [...base].filter((k) => !keys.has(k));
    const extra = [...keys].filter((k) => !base.has(k));
    if (missing.length) problems.push(`extensions/${id}/locales/${code}.json: faltam ${missing.join(', ')}`);
    if (extra.length) problems.push(`extensions/${id}/locales/${code}.json: sobram ${extra.join(', ')}`);
  }
  const usedHere = new Set();
  for (const file of sources(extDir)) {
    const text = fs.readFileSync(file, 'utf8');
    for (const m of text.matchAll(/\bt\(\s*'([\w.]+)'/g)) usedHere.add(m[1]);
  }
  const unknownHere = [...usedHere].filter((k) => !base.has(k));
  if (unknownHere.length) problems.push(`extensions/${id}: usadas no código e ausentes no en.json: ${unknownHere.join(', ')}`);
}

if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`OK: ${en.size} chaves em ${Object.keys(locales).length} idiomas (${Object.keys(locales).sort().join(', ')})`);
