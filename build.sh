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
npm run install:app || { echo "Build failed."; exit 1; }
open "/Applications/Mini Office.app"
echo "Mini Office installed and reopened."
