const test = require('node:test');
const assert = require('node:assert');
const { parseMenu, keysTo } = require('../src/menu');

// Tela real do Claude Code (2026-11) pedindo aprovação de um comando.
const CLAUDE_APPROVAL = `
 Bash command
 Create empty file
╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌
 │ touch /tmp/work/enter.txt
╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌
 Do you want to proceed?
 ❯ 1. Yes
   2. Yes, and always allow access to /private/tmp/claude-501/-Users-leandro-jobs
      -83cf-572f1c1a1f6f/scratchpad/ptytest/work from this project
   3. Yes, and switch to auto mode · auto mode handles these prompts for you
   4. No
 Esc to cancel · Tab to amend
`.split('\n');

test('lê o pedido de aprovação do Claude Code', () => {
  const menu = parseMenu(CLAUDE_APPROVAL);
  assert.equal(menu.question, 'Do you want to proceed?');
  assert.equal(menu.selected, 1);
  assert.deepEqual(
    menu.options.map((o) => o.n),
    [1, 2, 3, 4],
  );
  assert.equal(menu.options[0].label, 'Yes');
  assert.match(menu.options[1].label, /always allow access .* from this project$/);
  assert.equal(menu.options[3].label, 'No');
});

test('a opção marcada não precisa ser a primeira', () => {
  const lines = `
 Quick safety check: Is this a project you trust?

 ❯ 1. No, exit
   2. Yes, I trust this folder

 Enter to confirm · Esc to cancel`.split('\n');
  const menu = parseMenu(lines);
  assert.equal(menu.selected, 1);
  assert.equal(menu.options[1].label, 'Yes, I trust this folder');
  assert.equal(keysTo(menu, 2), '\x1b[B');
});

test('lê o menu do Codex', () => {
  const lines = `
  Would you like to run the following command?
  $ npm test
› 1. Yes, proceed (y)
  2. Yes, and don't ask again for this command (a)
  3. No, and tell Codex what to do differently (esc)
  Press enter to confirm or esc to cancel`.split('\n');
  const menu = parseMenu(lines);
  assert.equal(menu.options.length, 3);
  assert.equal(menu.selected, 1);
  assert.equal(menu.question, '$ npm test');
});

test('sem opção marcada não é menu', () => {
  assert.equal(parseMenu(['Steps:', '1. Build', '2. Test']), null);
  assert.equal(parseMenu(['❯ hello']), null);
  assert.equal(parseMenu([]), null);
});

test('pega o último menu da tela e respeita o cursor no meio', () => {
  const lines = ['❯ 1. old', '  2. old', '', '', '', 'Pick one', '  1. A', '❯ 2. B', '  3. C'];
  const menu = parseMenu(lines);
  assert.equal(menu.question, 'Pick one');
  assert.equal(menu.selected, 2);
  assert.equal(keysTo(menu, 1), '\x1b[A');
  assert.equal(keysTo(menu, 3), '\x1b[B');
  assert.equal(keysTo(menu, 2), '');
});

// Tela real do Claude Code (2026-11) numa pasta nova: menu sem número.
const CLAUDE_TRUST = `
 Quick safety check: Is this a project you created or one you trust? (Like your own code, a well-known open source project,
 or work from your team). If not, take a moment to review what's in this folder first.

 Claude Code'll be able to read, edit, and execute files here.

 Security guide

 ❯ No, exit
   Yes, I trust this folder

 Enter to confirm · Esc to cancel
`.split('\n');

test('lê o menu sem número do "confiar nesta pasta?"', () => {
  const menu = parseMenu(CLAUDE_TRUST);
  assert.deepEqual(menu.options, [
    { n: 1, label: 'No, exit' },
    { n: 2, label: 'Yes, I trust this folder' },
  ]);
  assert.equal(menu.selected, 1);
  assert.equal(menu.question, 'Security guide');
  assert.equal(keysTo(menu, 2), '\x1b[B');
});

test('um pedido antigo na tela não vira menu', () => {
  const lines = `
❯ Use the Bash tool to run exactly: touch /private/tmp/claude-501/-Users-leandro-jobs-leandro-mini-office/e9739576-593f
  -4238-83cf-572f1c1a1f6f/scratchpad/ptytest/work/esc.txt
  Ran 1 shell command
  ⎿  Interrupted · What should Claude do instead?
────────────────────────
❯ 
────────────────────────
  ⏸ manual mode on · ? for shortcuts`.split('\n');
  assert.equal(parseMenu(lines), null);
});
