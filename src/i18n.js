// Idiomas do app. Cada idioma é um arquivo em src/locales/<código>.json com as
// mesmas chaves do en.json (o padrão). Para incluir um idioma novo, basta
// copiar o en.json, traduzir os valores e trocar o "_meta". Chave que faltar
// num idioma cai no inglês; se faltar no inglês também, aparece a própria chave.
// {nome} no texto é trocado pelo valor passado em t(chave, { nome }).
const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, 'locales');
const FALLBACK = 'en';

let catalogs = {}; // código -> { _meta, ...chaves }
let current = FALLBACK;

function load() {
  catalogs = {};
  for (const file of fs.readdirSync(DIR)) {
    if (!file.endsWith('.json')) continue;
    try {
      catalogs[path.basename(file, '.json')] = JSON.parse(fs.readFileSync(path.join(DIR, file), 'utf8'));
    } catch (err) {
      console.warn(`[i18n] ${file} inválido`, err.message);
    }
  }
}

function has(lang) {
  return Object.hasOwn(catalogs, lang);
}

function setLanguage(lang) {
  current = has(lang) ? lang : FALLBACK;
  return current;
}

function format(text, vars) {
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined ? String(vars[k]) : m));
}

function t(key, vars) {
  const text = catalogs[current]?.[key] ?? catalogs[FALLBACK]?.[key] ?? key;
  return format(text, vars);
}

// Textos do idioma atual com o inglês por baixo, para a interface.
function bundle() {
  const { _meta: _fallbackMeta, ...base } = catalogs[FALLBACK] || {};
  const { _meta, ...strings } = catalogs[current] || {};
  return {
    lang: current,
    locale: _meta?.locale || current,
    strings: { ...base, ...strings },
    languages: languages(),
  };
}

function languages() {
  return Object.entries(catalogs)
    .map(([code, c]) => ({ code, name: c._meta?.name || code }))
    .sort((a, b) => (a.code === FALLBACK ? -1 : b.code === FALLBACK ? 1 : a.name.localeCompare(b.name)));
}

load();

// O texto da chave em todos os idiomas (sem repetir).
const everywhere = (key) => [...new Set(Object.values(catalogs).map((c) => c[key]).filter((v) => typeof v === 'string'))];

module.exports = { load, setLanguage, t, bundle, languages, has, everywhere, FALLBACK, current: () => current };
