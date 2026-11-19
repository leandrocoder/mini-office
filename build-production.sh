#!/bin/bash
# Builds and installs the protected Mini Office (bytecode, obfuscation, Electron Fuses), in a
# separate Terminal window like ./build.sh. This one reads the phone UI only from inside the app.
exec "$(cd "$(dirname "$0")" && pwd)/build.sh" --production
