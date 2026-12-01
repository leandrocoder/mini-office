// Diferenças entre macOS e Linux que o processo principal precisa saber.
// O app nasceu no Mac; aqui ficam os equivalentes no Linux.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const isMac = process.platform === 'darwin';

// Shell usado quando o SHELL não está definido (app aberto por um atalho, por exemplo).
function defaultShell(env = process.env) {
  if (env.SHELL) return env.SHELL;
  return isMac ? '/bin/zsh' : '/bin/bash';
}

// Nome completo da conta: no Mac vem do `id -F`; no Linux, do campo GECOS do passwd
// ("Nome Sobrenome,sala,telefone,...").
function systemFullName() {
  try {
    if (isMac) return execFileSync('/usr/bin/id', ['-F'], { encoding: 'utf8' }).trim();
    const line = execFileSync('getent', ['passwd', os.userInfo().username], { encoding: 'utf8' });
    return (line.split(':')[4] || '').split(',')[0].trim();
  } catch {
    return '';
  }
}

function inPath(bin, env = process.env) {
  return (env.PATH || '')
    .split(path.delimiter)
    .some((dir) => dir && fs.existsSync(path.join(dir, bin)));
}

// Comando para abrir um terminal novo rodando `command` (Linux). Cada terminal tem a sua
// sintaxe; o primeiro que existir no PATH ganha. A janela continua aberta no fim, como no
// Terminal do Mac. Retorna null se nenhum terminal conhecido estiver instalado.
function linuxTerminal(command, { env = process.env, quote } = {}) {
  const shell = defaultShell(env);
  const keepOpen = `${command}; exec ${shell}`;
  const args = [shell, '-lc', keepOpen];
  const asString = args.map(quote).join(' ');
  const candidates = [
    ['ptyxis', ['--new-window', '-x', asString]], // padrão do Ubuntu 25.10+
    ['gnome-terminal', ['--', ...args]],
    ['konsole', ['-e', ...args]],
    ['xfce4-terminal', ['-x', ...args]],
    ['kitty', args],
    ['alacritty', ['-e', ...args]],
    ['x-terminal-emulator', ['-e', ...args]], // alternativa do Debian
    ['xterm', ['-e', ...args]],
  ];
  const found = candidates.find(([bin]) => inPath(bin, env));
  return found ? { file: found[0], args: found[1] } : null;
}

module.exports = { isMac, defaultShell, systemFullName, linuxTerminal };
