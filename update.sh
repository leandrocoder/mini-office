#!/bin/bash
# Updates Mini Office from main: resets the repo to origin/main, installs the packages, builds
# and reopens the app.
# The app runs this in a new terminal window when you click "Update available".
#   ./update.sh               dev build (like ./build.sh)
#   ./update.sh --production  protected build (like ./build-production.sh)
#   --commit <sha>            the commit the app saw on GitHub: stops if origin doesnt have it
#   --pid <pid>               the Mini Office that started the update: closed before npm i
# It always ends on main, equal to origin/main: from another branch it switches to main, and
# uncommitted changes and local commits on main are thrown away.

# The whole script is one { } block: bash reads it all before running, so the reset below can
# replace this file without breaking the run.
{
DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$DIR" || exit 1

EXTRA=""
WANT=""
APP_PID=""
while [ $# -gt 0 ]; do
  case "$1" in
    --production) EXTRA="--production" ;;
    --commit) WANT="$2"; shift ;;
    --pid) APP_PID="$2"; shift ;;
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

git rev-parse --git-dir >/dev/null 2>&1 || fail "this folder is not a git repository."

echo "Downloading the last version of main..."
git fetch origin || fail "git fetch failed (see above)."
# The app checks main on GitHub, but this repo fetches from its own origin (it can be a local
# copy). Without this check it would rebuild the same version and still show the update.
if [ -n "$WANT" ] && ! git merge-base --is-ancestor "$WANT" origin/main 2>/dev/null; then
  fail "the new version ($WANT) is not on origin yet. This repo fetches from $(git remote get-url origin), update that first."
fi
# Switches to main (from any branch) and resets it to origin/main, like git reset --hard.
git checkout -f -B main origin/main || fail "git checkout failed (see above)."
git reset --hard origin/main || fail "git reset failed (see above)."
echo

# Closes the Mini Office that started the update (it saves its state on SIGTERM), waiting up
# to 30s before forcing it. Only one instance runs at a time, so the new app would otherwise
# just bring the old window to the front. build.sh still closes the installed app too.
if [[ "$APP_PID" =~ ^[0-9]+$ ]] && kill -0 "$APP_PID" 2>/dev/null; then
  echo "Closing Mini Office..."
  kill -TERM "$APP_PID" 2>/dev/null
  for _ in $(seq 30); do
    kill -0 "$APP_PID" 2>/dev/null || break
    sleep 1
  done
  if kill -0 "$APP_PID" 2>/dev/null; then
    echo "Mini Office did not quit, forcing it."
    kill -KILL "$APP_PID" 2>/dev/null
    sleep 1
  fi
  echo
fi

echo "Installing packages..."
. "$DIR/scripts/find-npm.sh"
command -v npm >/dev/null || fail "npm not found. Install Node.js or add it to the PATH in ~/.profile."
npm i || fail "npm install failed (see above)."
echo

# build.sh closes the app, builds, installs and reopens it, here in this window.
# No UI test here: it opens the app in a test profile, and that is for whoever changes the code,
# not for whoever is updating (scripts/package.js).
export MINI_OFFICE_SKIP_SMOKE=1
exec "$DIR/build.sh" --run $EXTRA
}
