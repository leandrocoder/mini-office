const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const sk = require('../src/skills');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mo-skills-'));
const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof text === 'string' ? text : JSON.stringify(text));
};

test('lê e escreve o SKILL.md', () => {
  const text = sk.formatSkill({ name: 'revisar', description: 'Revisa "PRs": passo a passo', body: '# Passos\n\n1. Ler' });
  assert.deepEqual(sk.parseSkill(text), { name: 'revisar', description: 'Revisa "PRs": passo a passo', body: '# Passos\n\n1. Ler' });
  assert.deepEqual(sk.parseSkill("---\nname: x\ndescription: 'it''s'\n---\ncorpo"), { name: 'x', description: "it's", body: 'corpo' });
  assert.deepEqual(sk.parseSkill('sem cabeçalho'), { name: '', description: '', body: 'sem cabeçalho' });
});

test('biblioteca: cria, edita, renomeia e apaga', () => {
  const dir = tmp();
  assert.deepEqual(sk.saveSkill(dir, { name: 'Bad Name', description: 'x', body: '' }), { error: 'name' });
  assert.deepEqual(sk.saveSkill(dir, { name: 'ok', description: '  ', body: '' }), { error: 'description' });
  assert.equal(sk.saveSkill(dir, { name: 'deploy', description: 'Faz deploy', body: 'passos' }).skill.name, 'deploy');
  assert.deepEqual(sk.saveSkill(dir, { name: 'deploy', description: 'outra', body: '' }), { error: 'exists' });
  sk.saveSkill(dir, { name: 'release', description: 'Lança\nversão', body: 'b', previous: 'deploy' });
  assert.deepEqual(sk.listLibrary(dir), [{ name: 'release', description: 'Lança versão', body: 'b' }]);
  assert.equal(sk.deleteSkill(dir, 'release'), true);
  assert.equal(sk.deleteSkill(dir, '../x'), false);
  assert.deepEqual(sk.listLibrary(dir), []);
  assert.deepEqual(sk.listLibrary(path.join(dir, 'nao-existe')), []);
});

test('lista plugins e skills instalados no Claude e no Codex', () => {
  const home = tmp();
  const claude = path.join(home, '.claude');
  const codex = path.join(home, '.codex');
  const cwd = path.join(home, 'proj');
  const install = path.join(claude, 'plugins', 'cache', 'loja', 'fmt', '1.0.0');
  write(path.join(install, '.claude-plugin', 'plugin.json'), { name: 'fmt', description: 'Formata código' });
  write(path.join(claude, 'plugins', 'installed_plugins.json'), {
    version: 2,
    plugins: { 'fmt@loja': [{ scope: 'user', installPath: install }], 'velho@loja': { installPath: '/nada' }, 'sem arroba': [] },
  });
  write(path.join(claude, 'settings.json'), { enabledPlugins: { 'fmt@loja': true } });
  write(path.join(claude, 'skills', 'pessoal', 'SKILL.md'), '---\nname: pessoal\ndescription: Minha\n---\nx');
  write(path.join(cwd, '.claude', 'skills', 'proj-skill', 'SKILL.md'), '---\ndescription: Do projeto\n---\nx');
  write(path.join(codex, 'skills', 'cx', 'SKILL.md'), '---\nname: cx\ndescription: Codex\n---\nx');
  write(path.join(codex, 'skills', '.system', 'sys', 'SKILL.md'), '---\nname: sys\n---\nx');
  write(path.join(codex, 'skills', 'mini-office-deploy', 'SKILL.md'), '---\nname: deploy\n---\nx');

  const list = sk.listInstalled({ cwd, claudeDirs: [claude], codexHomes: [codex], home });
  assert.deepEqual(
    list.map((i) => [i.id, i.scope, i.on, i.description]),
    [
      ['plugin:fmt@loja', 'user', true, 'Formata código'],
      ['plugin:velho@loja', 'user', false, ''],
      ['skill:pessoal', 'user', true, 'Minha'],
      ['skill:proj-skill', 'project', true, 'Do projeto'],
      ['codex:cx', 'user', true, 'Codex'],
    ],
  );
});

test('escolhas: limpa, soma escritório e agente, o agente vence', () => {
  assert.equal(sk.cleanConfig({ library: ['../x'], toggles: { 'bad id': true } }), null);
  assert.deepEqual(sk.cleanConfig({ library: ['a', 'a', 'b'], toggles: { 'plugin:fmt@loja': false, 'skill:x': 'yes' } }), {
    library: ['a', 'b'],
    toggles: { 'plugin:fmt@loja': false },
  });
  const office = { skills: { library: ['deploy'], toggles: { 'plugin:fmt@loja': false, 'skill:pessoal': false } } };
  const agent = { skills: { library: ['review'], toggles: { 'plugin:fmt@loja': true } } };
  assert.deepEqual(sk.effective(office, agent), {
    library: ['deploy', 'review'],
    toggles: { 'plugin:fmt@loja': true, 'skill:pessoal': false },
  });
  assert.deepEqual(sk.effective(undefined, {}), { library: [], toggles: {} });
  assert.notEqual(sk.signature(sk.effective(office, agent)), sk.signature(sk.effective(office, {})));
});

test('sessão do Claude: plugin local com as skills e mudanças nos instalados', () => {
  const lib = tmp();
  const out = path.join(tmp(), 'agente');
  sk.saveSkill(lib, { name: 'deploy', description: 'Deploy', body: 'passos' });
  const eff = { library: ['deploy', 'apagada'], toggles: { 'plugin:fmt@loja': false, 'skill:pessoal': false, 'skill:outra': true, 'codex:cx': false } };
  const s = sk.claudeSession(eff, lib, out);
  assert.equal(s.pluginDir, out);
  assert.equal(JSON.parse(fs.readFileSync(path.join(out, '.claude-plugin', 'plugin.json'), 'utf8')).name, sk.PLUGIN_NAME);
  assert.ok(fs.existsSync(path.join(out, 'skills', 'deploy', 'SKILL.md')));
  assert.ok(!fs.existsSync(path.join(out, 'skills', 'apagada')));
  assert.deepEqual(s.enabledPlugins, { 'fmt@loja': false });
  assert.deepEqual(s.skillOverrides, { pessoal: 'off', outra: 'on' });
  assert.deepEqual(s.deny, ['Skill(pessoal)']);
  // sem skills da biblioteca: sem plugin, e a pasta antiga some
  assert.equal(sk.claudeSession({ library: [], toggles: {} }, lib, out).pluginDir, null);
  assert.ok(!fs.existsSync(out));
});

test('Codex: copia as skills usadas, tira as velhas e desliga as que o agente não tem', () => {
  const lib = tmp();
  const codex = tmp();
  sk.saveSkill(lib, { name: 'deploy', description: 'Deploy', body: 'x' });
  sk.saveSkill(lib, { name: 'review', description: 'Review', body: 'x' });
  write(path.join(codex, 'skills', 'mini-office-velha', 'SKILL.md'), 'x');
  write(path.join(codex, 'skills', 'da-pessoa', 'SKILL.md'), 'x');
  assert.deepEqual(sk.syncCodex(lib, [codex], ['deploy', 'review', 'nao-existe']), ['deploy', 'review']);
  assert.deepEqual(fs.readdirSync(path.join(codex, 'skills')).sort(), ['da-pessoa', 'mini-office-deploy', 'mini-office-review']);
  assert.equal(
    sk.codexConfig({ library: ['deploy'], toggles: { 'codex:da-pessoa': false, 'plugin:x@y': false } }, ['deploy', 'review']),
    'skills.config=[{name="review",enabled=false},{name="da-pessoa",enabled=false}]',
  );
  assert.equal(sk.codexConfig({ library: ['deploy'], toggles: {} }, ['deploy']), null);
});
