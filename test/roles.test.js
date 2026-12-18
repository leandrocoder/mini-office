const test = require('node:test');
const assert = require('node:assert');
const i18n = require('../src/i18n');
const roles = require('../src/roles');

const names = (id) => i18n.everywhere(`role.${id}.name`);

test('every role has a prompt, and a name and description in every language', () => {
  for (const id of roles.IDS) assert.ok(roles.promptOf(id).length > 100, id);
  for (const { code } of i18n.languages()) {
    i18n.setLanguage(code);
    for (const id of roles.IDS) {
      for (const part of ['name', 'desc']) assert.notStrictEqual(i18n.t(`role.${id}.${part}`), `role.${id}.${part}`, `${code} ${id}.${part}`);
    }
  }
  i18n.setLanguage(i18n.FALLBACK);
});

test('a profession typed by hand becomes the role with that name, in any language', () => {
  assert.strictEqual(roles.roleFromText(' software engineer ', names), 'engineer');
  assert.strictEqual(roles.roleFromText('Artista', names), 'artist');
  assert.strictEqual(roles.roleFromText('Diseñador', names), 'designer');
  assert.strictEqual(roles.roleFromText('Code reviewer', names), '');
  assert.strictEqual(roles.roleFromText('', names), '');
});

test('cleanRole keeps only known roles', () => {
  assert.strictEqual(roles.cleanRole('qa'), 'qa');
  assert.strictEqual(roles.cleanRole('ceo'), '');
  assert.strictEqual(roles.cleanRole(undefined), '');
});
