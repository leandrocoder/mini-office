#!/bin/bash
# Makes sure the login keychain has "Mini Office Local Signing", a self-signed certificate
# the Mac build is signed with (scripts/package.js).
#
# Why: an ad-hoc signature changes on every build, so macOS sees each update as a new app and
# asks for every permission again (folders, notifications, keychain...). Signed with the same
# certificate every time, the app keeps its identity and the permissions stay.
#
# Runs once per Mac: creates the certificate, imports it and trusts it for code signing.
# macOS asks for your password to trust it. Later builds find it and do nothing.
# Exits 0 when the identity is ready to sign, 1 otherwise (the build then signs ad-hoc).

NAME="Mini Office Local Signing"
KEYCHAIN="$HOME/Library/Keychains/login.keychain-db"

ready() { security find-identity -v -p codesigning "$KEYCHAIN" 2>/dev/null | grep -qF "\"$NAME\""; }

ready && exit 0

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

if ! security find-certificate -c "$NAME" "$KEYCHAIN" >/dev/null 2>&1; then
  echo "Creating the signing certificate \"$NAME\" (once per Mac)..."
  cat >"$TMP/cert.cnf" <<EOF
[req]
distinguished_name = dn
prompt = no
x509_extensions = ext
[dn]
CN = $NAME
[ext]
basicConstraints = critical, CA:false
keyUsage = critical, digitalSignature
extendedKeyUsage = critical, codeSigning
EOF
  # The system LibreSSL writes a .p12 that `security import` reads (OpenSSL 3+ needs -legacy).
  /usr/bin/openssl req -x509 -newkey rsa:2048 -nodes -days 7300 -config "$TMP/cert.cnf" \
    -keyout "$TMP/key.pem" -out "$TMP/cert.pem" 2>/dev/null || { echo "openssl failed."; exit 1; }
  /usr/bin/openssl pkcs12 -export -inkey "$TMP/key.pem" -in "$TMP/cert.pem" -name "$NAME" \
    -out "$TMP/id.p12" -passout pass:mini-office || { echo "openssl failed."; exit 1; }
  # -T: codesign can use the key without asking each build.
  security import "$TMP/id.p12" -k "$KEYCHAIN" -P mini-office -T /usr/bin/codesign >/dev/null ||
    { echo "Could not import the certificate into the login keychain."; exit 1; }
fi

security find-certificate -c "$NAME" -p "$KEYCHAIN" >"$TMP/cert.pem" || exit 1
echo "Trusting \"$NAME\" for code signing. macOS asks for your password once."
security add-trusted-cert -p codeSign -k "$KEYCHAIN" "$TMP/cert.pem" ||
  { echo "The certificate was not trusted."; exit 1; }

ready
