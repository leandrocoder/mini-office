#!/usr/bin/env bash
# Cria o perfil do AppArmor que deixa o Mini Office usar o sandbox do Chromium no Ubuntu 24.04+
# (que bloqueia user namespaces para apps sem perfil). É o mesmo esquema que o Ubuntu usa para
# outros apps Electron: o perfil não restringe o app, só libera "userns".
# Uso: sudo bash scripts/linux/apparmor.sh [executável ...]
#   sem argumentos: o app instalado (~/.local/opt/mini-office/mini-office) e o Electron do
#   repositório (node_modules/electron/dist/electron, usado pelo npm start)
set -euo pipefail

[ "$(id -u)" -eq 0 ] || { echo "Execute com: sudo bash $0"; exit 1; }
USER_HOME="$(getent passwd "${SUDO_USER:-root}" | cut -d: -f6)"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"

if [ $# -gt 0 ]; then TARGETS=("$@"); else
  TARGETS=("$USER_HOME/.local/opt/mini-office/mini-office" "$ROOT/node_modules/electron/dist/electron")
fi

PROFILE=/etc/apparmor.d/mini-office
{
  echo "# Gerado por scripts/linux/apparmor.sh do Mini Office"
  echo "abi <abi/4.0>,"
  echo "include <tunables/global>"
  i=0
  for bin in "${TARGETS[@]}"; do
    case "$bin" in *[[:space:]\"]*) echo "Caminho com espaço ou aspas não suportado: $bin" >&2; exit 1 ;; esac
    echo
    echo "profile mini-office-$i $bin flags=(unconfined) {"
    echo "  userns,"
    echo "  include if exists <local/mini-office>"
    echo "}"
    i=$((i + 1))
  done
} > "$PROFILE.tmp"
mv "$PROFILE.tmp" "$PROFILE"
apparmor_parser -r "$PROFILE"
echo "Perfil carregado: $PROFILE"
printf '  %s\n' "${TARGETS[@]}"
