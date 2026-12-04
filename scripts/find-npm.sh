# Sourced by update.sh and build.sh. The app opens them in a new terminal with a login shell,
# which doesnt read ~/.bashrc (where Node installs often add their PATH), so npm can be missing.
# If it is, this looks in the usual Node install places and adds the first one found to PATH.

if ! command -v npm >/dev/null 2>&1; then
  for dir in \
    "$HOME/.local/node/bin" \
    "$HOME/.volta/bin" \
    "$HOME/.local/share/fnm/aliases/default/bin" \
    "$HOME/.fnm/aliases/default/bin" \
    $(ls -d "$HOME"/.nvm/versions/node/*/bin 2>/dev/null | sort -V -r) \
    /opt/homebrew/bin \
    /usr/local/bin; do
    if [ -x "$dir/npm" ]; then
      export PATH="$dir:$PATH"
      break
    fi
  done
fi
