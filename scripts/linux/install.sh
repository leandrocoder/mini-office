#!/usr/bin/env bash
# Instala o build do Linux (dist/Mini Office-linux-<arch>) para o usuário atual, sem sudo:
#   ~/.local/opt/mini-office/               o app
#   ~/.local/bin/mini-office                atalho para o terminal
#   ~/.local/share/applications/...desktop  entrada no menu de aplicativos
# Fecha o app aberto antes (espera até 30s para ele salvar o estado) e não reabre.
# Uso: bash scripts/linux/install.sh   (ou npm run install:app, que gera o build antes)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
ARCH="$(node -p process.arch 2>/dev/null || uname -m | sed 's/x86_64/x64/;s/aarch64/arm64/')"
SRC="$ROOT/dist/Mini Office-linux-$ARCH"
DEST="$HOME/.local/opt/mini-office"
BIN="$DEST/mini-office"
DATA="${XDG_DATA_HOME:-$HOME/.local/share}"

[ -x "$SRC/mini-office" ] || { echo "Build não encontrado em $SRC. Rode antes: npm run package"; exit 1; }

if pgrep -f "^$BIN" >/dev/null; then
  echo "Fechando o Mini Office..."
  pkill -TERM -f "^$BIN" || true
  for _ in $(seq 30); do pgrep -f "^$BIN" >/dev/null || break; sleep 1; done
  if pgrep -f "^$BIN" >/dev/null; then echo "O Mini Office não fechou, forçando."; pkill -KILL -f "^$BIN" || true; sleep 1; fi
fi

mkdir -p "$(dirname "$DEST")" "$HOME/.local/bin" "$DATA/applications" "$DATA/icons/hicolor/512x512/apps"
rm -rf "$DEST.new"
cp -a "$SRC" "$DEST.new"
rm -rf "$DEST"
mv "$DEST.new" "$DEST"
ln -sf "$BIN" "$HOME/.local/bin/mini-office"
# The menu icon. A copy of the repo made without the build/ folder (some copy tools skip
# folders named "build") uses the phone page icon, the same picture at 512x512.
ICON="$DATA/icons/hicolor/512x512/apps/mini-office.png"
if [ -f "$ROOT/build/icon.png" ]; then
  cp "$ROOT/build/icon.png" "$ICON"
elif [ -f "$ROOT/src/remote/icon-512.png" ]; then
  cp "$ROOT/src/remote/icon-512.png" "$ICON"
  echo "Aviso: build/icon.png não existe nesta cópia; usei src/remote/icon-512.png no menu."
else
  echo "Aviso: build/icon.png não existe; o app foi instalado sem ícone no menu."
fi

cat > "$DATA/applications/mini-office.desktop" <<DESKTOP
[Desktop Entry]
Type=Application
Name=Mini Office
Comment=Terminal com agentes Claude e Codex
Exec="$BIN" %U
Icon=mini-office
Terminal=false
Categories=Development;
StartupWMClass=Mini Office
DESKTOP
update-desktop-database "$DATA/applications" >/dev/null 2>&1 || true
gtk-update-icon-cache -q "$DATA/icons/hicolor" >/dev/null 2>&1 || true

echo "Mini Office instalado em $DEST"

# Ubuntu 24.04+: o AppArmor bloqueia o sandbox do Chromium para apps sem perfil. Sem isso o app
# não abre ("The SUID sandbox helper binary was found, but is not configured correctly").
if [ "$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null || echo 0)" = 1 ] \
   && ! grep -qsF "$BIN" /etc/apparmor.d/mini-office; then
  echo
  echo "O Ubuntu bloqueia o sandbox do Chromium para apps sem perfil no AppArmor, e o Mini Office"
  echo "não abre sem ele. Falta liberar (uma vez só, precisa de sudo)."
  answer=n
  if [ -t 0 ] && [ -t 1 ]; then
    read -r -p "Liberar agora? A senha do sudo vai ser pedida. [S/n] " answer || answer=n
    answer=${answer:-s}
  fi
  case "$answer" in
    [sSyY]*) sudo bash "$ROOT/scripts/linux/apparmor.sh" ;;
    *) echo "Quando quiser: npm run linux:sandbox   (ou sudo bash \"$ROOT/scripts/linux/apparmor.sh\")" ;;
  esac
fi
echo
echo "Para abrir: menu de aplicativos > Mini Office, ou mini-office no terminal."
