// Instala o build de dist/: no Mac em /Applications (fecha o app aberto e troca pelo novo);
// no Linux em ~/.local/opt/mini-office com atalho no menu (scripts/linux/install.sh).
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.join(__dirname, '..');

if (process.platform === 'darwin') {
  execFileSync(
    '/bin/sh',
    ['-c', 'osascript -e "quit app \\"Mini Office\\"" ; rm -rf "/Applications/Mini Office.app" && ditto "dist/Mini Office-darwin-arm64/Mini Office.app" "/Applications/Mini Office.app"'],
    { cwd: root, stdio: 'inherit' },
  );
} else if (process.platform === 'linux') {
  execFileSync('bash', [path.join(__dirname, 'linux', 'install.sh')], { cwd: root, stdio: 'inherit' });
} else {
  console.error(`copy:app ainda não suporta ${process.platform}`);
  process.exit(1);
}
