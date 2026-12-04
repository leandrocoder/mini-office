#!/bin/bash
# Builds and installs Mini Office in a separate Terminal window, so the build
# keeps running even when the app (and the agent that started it) is closed.
# This is the dev build: no code protection, and the phone UI is read straight from
# src/remote/ui in this repo. For the protected build, use ./build-production.sh.
#   ./build.sh               opens a new Terminal window and runs the dev build there
#   ./build.sh --production  same, with the protected build (used by build-production.sh)
#   ./build.sh --run [...]   runs the build in the current shell (used by that window)

DIR="$(cd "$(dirname "$0")" && pwd)"
. "$DIR/scripts/find-npm.sh"

RUN=0
PRODUCTION=0
for arg in "$@"; do
  case "$arg" in
    --run) RUN=1 ;;
    --production) PRODUCTION=1 ;;
  esac
done

# Linux: não há o Terminal do macOS. Roda o build aqui mesmo, fecha o app instalado (o
# scripts/linux/install.sh espera ele salvar o estado) e reabre no fim.
if [ "$(uname)" = Linux ]; then
  cd "$DIR" || exit 1
  if [ "$PRODUCTION" = 1 ]; then
    npm run install:app:production || { echo "Build failed."; exit 1; }
  else
    npm run install:app || { echo "Build failed."; exit 1; }
  fi
  nohup "$HOME/.local/opt/mini-office/mini-office" >/dev/null 2>&1 &
  echo "Mini Office installed and reopened."
  exit 0
fi

if [ "$RUN" = 0 ]; then
  EXTRA=""
  [ "$PRODUCTION" = 1 ] && EXTRA=" --production"
  osascript <<EOF >/dev/null
tell application "Terminal"
  do script "'$DIR/build.sh' --run$EXTRA"
  activate
end tell
EOF
  if [ "$PRODUCTION" = 1 ]; then
    echo "Production build started in a new Terminal window."
  else
    echo "Dev build started in a new Terminal window."
  fi
  exit 0
fi

cd "$DIR" || exit 1

# Closes Mini Office first, so the build doesnt compete with the running app.
# Waits up to 30s for a normal quit (it saves its state), then forces it.
APP_BIN="/Applications/Mini Office.app/Contents/MacOS/Mini Office"
app_running() { ps -axo comm= | grep -qxF "$APP_BIN"; }

if app_running; then
  echo "Closing Mini Office..."
  osascript -e 'quit app "Mini Office"' >/dev/null 2>&1
  for _ in $(seq 30); do
    app_running || break
    sleep 1
  done
  if app_running; then
    echo "Mini Office did not quit, forcing it."
    pkill -f "^$APP_BIN"
    sleep 1
  fi
fi

if [ "$PRODUCTION" = 1 ]; then
  npm run install:app:production || { echo "Build failed."; exit 1; }
else
  npm run install:app || { echo "Build failed."; exit 1; }
fi
open "/Applications/Mini Office.app"
echo "Mini Office installed and reopened."
