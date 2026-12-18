#!/usr/bin/env bash
# Build, sign and notarize MNML-<version>.dmg on your Mac. Credentials come from the environment only.
#   export APPLE_ID="you@example.com"
#   export APPLE_APP_SPECIFIC_PASSWORD="xxxx-xxxx-xxxx-xxxx"
#   export APPLE_TEAM_ID="ABCDE12345"
# The "Developer ID Application" certificate must be in your login keychain
# (or set CSC_LINK / CSC_KEY_PASSWORD to a .p12 path and password).
set -euo pipefail
cd "$(dirname "$0")/.."

[ "$(uname)" = "Darwin" ] || { echo "Run this on a Mac." >&2; exit 1; }
for v in APPLE_ID APPLE_APP_SPECIFIC_PASSWORD APPLE_TEAM_ID; do
  [ -n "${!v:-}" ] || { echo "Missing environment variable: $v" >&2; exit 1; }
done
if [ -z "${CSC_LINK:-}" ] && ! security find-identity -v -p codesigning | grep -q "Developer ID Application"; then
  echo "No 'Developer ID Application' certificate in your keychain." >&2; exit 1
fi

npm install
rm -rf dist
npx electron-builder --mac --publish never --config.mac.notarize=true

APP="$(ls -d dist/mac-universal/*.app | head -1)"
codesign --verify --deep --strict --verbose=2 "$APP"
spctl --assess --type execute --verbose=4 "$APP"
xcrun stapler validate "$APP"
echo
echo "Signed and notarized: $(ls dist/*.dmg)"
