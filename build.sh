#!/bin/bash
# Builds and installs Mini Office in a separate Terminal window, so the build
# keeps running even when the app (and the agent that started it) is closed.
#   ./build.sh        opens a new Terminal window and runs the build there
#   ./build.sh --run  runs the build in the current shell (used by that window)

DIR="$(cd "$(dirname "$0")" && pwd)"

if [ "$1" != "--run" ]; then
  osascript <<EOF >/dev/null
tell application "Terminal"
  do script "'$DIR/build.sh' --run"
  activate
end tell
EOF
  echo "Build started in a new Terminal window."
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

npm run install:app || { echo "Build failed."; exit 1; }
open "/Applications/Mini Office.app"
echo "Mini Office installed and reopened."
