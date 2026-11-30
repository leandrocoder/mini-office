// npm 11 bloqueia scripts de instalação por padrão. Este script garante
// que o binário do Electron foi baixado e que o spawn-helper do node-pty
// é executável (sem isso o node-pty falha com "posix_spawnp failed").
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.join(__dirname, '..');

const electronDist = path.join(root, 'node_modules', 'electron', 'dist');
if (!fs.existsSync(electronDist)) {
  execFileSync(process.execPath, [path.join(root, 'node_modules', 'electron', 'install.js')], {
    stdio: 'inherit',
  });
}

const prebuilds = path.join(root, 'node_modules', 'node-pty', 'prebuilds');
if (fs.existsSync(prebuilds)) {
  for (const dir of fs.readdirSync(prebuilds)) {
    const helper = path.join(prebuilds, dir, 'spawn-helper');
    if (fs.existsSync(helper)) fs.chmodSync(helper, 0o755);
  }
}

// Linux: o node-pty não traz binário pronto (só macOS e Windows) e o npm 11 bloqueia o script
// que compilaria. Compila para o Electron com o @electron/rebuild (precisa de build-essential
// e python3).
const ptyBinary = path.join(root, 'node_modules', 'node-pty', 'build', 'Release', 'pty.node');
const hasPrebuild = fs.existsSync(path.join(prebuilds, `${process.platform}-${process.arch}`));
if (process.platform === 'linux' && !hasPrebuild && !fs.existsSync(ptyBinary)) {
  console.log('Compilando o node-pty para o Electron (Linux)...');
  const rebuild = path.join(root, 'node_modules', '@electron', 'rebuild', 'lib', 'cli.js');
  execFileSync(process.execPath, [rebuild, '-f', '-w', 'node-pty'], { cwd: root, stdio: 'inherit' });
}
