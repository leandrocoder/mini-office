#!/bin/bash
# Tries the Remote extension (phone page and desktop mode) before publishing: builds the site, serves
# it on localhost and opens a second Mini Office with its own empty data and the extensions of the
# clone next to this repo (../mini-office-extensions), uncommitted changes included. The installed
# app and its data are not touched. Closing that Mini Office ends everything.
# Browsers only accept the page on localhost or HTTPS: open the link on this same computer.
set -e
cd "$(dirname "$0")/.."
PORT="${PORT:-8799}"
EXTENSIONS="${EXTENSIONS:-../mini-office-extensions}"
PROFILE="$(mktemp -d "${TMPDIR:-/tmp}/mini-office-try-XXXXXX")"
SERVER=""
cleanup() {
  [ -n "$SERVER" ] && kill "$SERVER" 2>/dev/null
  rm -rf "$PROFILE"
}
trap cleanup EXIT

npm run --silent build:site
mkdir -p "$PROFILE/data/extensions"
for manifest in "$EXTENSIONS"/*/extension.json; do
  cp -R "$(dirname "$manifest")" "$PROFILE/data/extensions/"
done
python3 -m http.server "$PORT" --bind 127.0.0.1 --directory site >/dev/null 2>&1 &
SERVER=$!

echo "Mini Office is opening. Remote screen > Allow access from a browser > Copy link."
env -u ELECTRON_RUN_AS_NODE MINI_OFFICE_REMOTE_URL="http://localhost:$PORT/app/" npx electron . --user-data-dir="$PROFILE" "$@"
