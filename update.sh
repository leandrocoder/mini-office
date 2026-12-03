#!/bin/bash
# Updates Mini Office from main: pulls, installs the packages, builds and reopens the app.
# The app runs this in a new terminal window when you click "Update available".
#   ./update.sh               dev build (like ./build.sh)
#   ./update.sh --production  protected build (like ./build-production.sh)
# It stops without changing anything if the repo is not on main or has uncommitted changes.

DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$DIR" || exit 1

EXTRA=""
for arg in "$@"; do
  [ "$arg" = --production ] && EXTRA="--production"
done

fail() {
  echo
  echo "Update stopped: $1"
  echo "Mini Office was not changed. You can close this window."
  exit 1
}

echo "Updating Mini Office in $DIR"
echo

BRANCH="$(git rev-parse --abbrev-ref HEAD 2>/dev/null)" || fail "this folder is not a git repository."
[ "$BRANCH" = main ] || fail "the repo is on the branch '$BRANCH'. Switch to main and try again."
[ -z "$(git status --porcelain --untracked-files=no)" ] ||
  fail "the repo has uncommitted changes. Commit or stash them and try again."

echo "Downloading the last version of main..."
git pull --ff-only origin main || fail "git pull failed (see above)."
echo

echo "Installing packages..."
npm install || fail "npm install failed (see above)."
echo

# build.sh closes the app, builds, installs and reopens it, here in this window.
exec "$DIR/build.sh" --run $EXTRA
