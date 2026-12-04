#!/bin/bash
# Updates Mini Office from main: resets the repo to origin/main, installs the packages, builds
# and reopens the app.
# The app runs this in a new terminal window when you click "Update available".
#   ./update.sh               dev build (like ./build.sh)
#   ./update.sh --production  protected build (like ./build-production.sh)
#   --commit <sha>            the commit the app saw on GitHub: stops if origin doesnt have it
# It stops without changing anything if the repo is not on main. Uncommitted changes and local
# commits on main are thrown away (git reset --hard).

DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$DIR" || exit 1

EXTRA=""
WANT=""
while [ $# -gt 0 ]; do
  case "$1" in
    --production) EXTRA="--production" ;;
    --commit) WANT="$2"; shift ;;
  esac
  shift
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

echo "Downloading the last version of main..."
git fetch origin || fail "git fetch failed (see above)."
# The app checks main on GitHub, but this repo fetches from its own origin (it can be a local
# copy). Without this check it would rebuild the same version and still show the update.
if [ -n "$WANT" ] && ! git merge-base --is-ancestor "$WANT" origin/main 2>/dev/null; then
  fail "the new version ($WANT) is not on origin yet. This repo fetches from $(git remote get-url origin), update that first."
fi
git reset --hard origin/main || fail "git reset failed (see above)."
echo

echo "Installing packages..."
npm i || fail "npm install failed (see above)."
echo

# build.sh closes the app, builds, installs and reopens it, here in this window.
exec "$DIR/build.sh" --run $EXTRA
