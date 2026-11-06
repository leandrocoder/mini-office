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
