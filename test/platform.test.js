const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const platform = require('../src/platform');

const quote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

function fakePath(bins) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mo-path-'));
  for (const b of bins) fs.writeFileSync(path.join(dir, b), '', { mode: 0o755 });
  return dir;
}

test('shell padrão: usa o SHELL, senão zsh no Mac e bash no Linux', () => {
  assert.equal(platform.defaultShell({ SHELL: '/usr/bin/fish' }), '/usr/bin/fish');
  assert.equal(platform.defaultShell({}), process.platform === 'darwin' ? '/bin/zsh' : '/bin/bash');
});

test('terminal do Linux: o primeiro conhecido no PATH, com a janela aberta no fim', () => {
  const env = { PATH: fakePath(['xterm', 'gnome-terminal']), SHELL: '/bin/bash' };
  const term = platform.linuxTerminal("npm run dev 'x'", { env, quote });
  assert.equal(term.file, 'gnome-terminal');
  assert.deepEqual(term.args, ['--', '/bin/bash', '-lc', "npm run dev 'x'; exec /bin/bash"]);
});

test('terminal do Linux: ptyxis recebe o comando num texto só, já com aspas', () => {
  const env = { PATH: fakePath(['ptyxis']), SHELL: '/bin/bash' };
  const term = platform.linuxTerminal('echo oi', { env, quote });
  assert.deepEqual(term.args, ['--new-window', '-x', "'/bin/bash' '-lc' 'echo oi; exec /bin/bash'"]);
});

test('terminal do Linux: nenhum instalado', () => {
  assert.equal(platform.linuxTerminal('ls', { env: { PATH: fakePath([]) }, quote }), null);
});

test('nome completo: texto (pode ser vazio), nunca exceção', () => {
  assert.equal(typeof platform.systemFullName(), 'string');
});
