#!/usr/bin/env bash
# Tudo de uma vez num clone novo, no Linux: confere o que falta, instala as dependências,
# gera o build, instala o app e libera o sandbox (pede a senha do sudo só nesse passo).
# Uso: npm run setup:linux   (ou bash scripts/linux/setup.sh)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"

missing=()
command -v node >/dev/null || missing+=("Node.js (https://nodejs.org ou nvm)")
command -v npm >/dev/null || missing+=("npm")
command -v make >/dev/null && command -v g++ >/dev/null || missing+=("build-essential  ->  sudo apt install build-essential")
command -v python3 >/dev/null || missing+=("python3  ->  sudo apt install python3")
if [ ${#missing[@]} -gt 0 ]; then
  echo "Falta instalar antes:"
  printf '  - %s\n' "${missing[@]}"
  exit 1
fi
command -v claude >/dev/null || echo "Aviso: o Claude Code (claude) não está no PATH. Os agentes precisam dele: https://claude.com/claude-code"

echo "==> npm install"
npm install
echo "==> Build e instalação"
npm run install:app
