#!/bin/bash
# Only on the disposable Mac of the protected release job.
set -euo pipefail
[[ "$GITHUB_ACTIONS" = true && "$RUNNER_ENVIRONMENT" = github-hosted && "$GITHUB_REF" = refs/heads/main && "$GITHUB_EVENT_NAME" = workflow_dispatch && "$MAC_RELEASE" = true ]] || exit 1
if [[ -z "$MAC_CERTIFICATE" || -z "$MAC_CERTIFICATE_PASSWORD" || -z "$MAC_APPLE_ID" || -z "$MAC_APP_PASSWORD" ]]; then
  echo "::warning::Missing Apple credentials. Only the test DMG was built. Do not distribute it."
  echo "### Test only — Apple credentials incomplete. No release DMG." >> "$GITHUB_STEP_SUMMARY"
  exit 0
fi

umask 077
private=$(mktemp -d "$RUNNER_TEMP/desktop.XXXXXX")
export CONSENS_KEYCHAIN="$private/sign.keychain-db"
export CONSENS_NOTARY_PROFILE=consens
cleanup() {
  security delete-keychain "$CONSENS_KEYCHAIN" >/dev/null 2>&1 || true
  rm -rf "$private"
}
trap cleanup EXIT
password=$(openssl rand -hex 32)
echo "::add-mask::$password"
printf '%s' "$MAC_CERTIFICATE" | base64 -D > "$private/app.p12"
unset MAC_CERTIFICATE
security create-keychain -p "$password" "$CONSENS_KEYCHAIN"
security set-keychain-settings -lut 3600 "$CONSENS_KEYCHAIN"
security unlock-keychain -p "$password" "$CONSENS_KEYCHAIN"
security import "$private/app.p12" -k "$CONSENS_KEYCHAIN" -P "$MAC_CERTIFICATE_PASSWORD" -T /usr/bin/codesign >/dev/null
unset MAC_CERTIFICATE_PASSWORD
rm "$private/app.p12"
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$password" "$CONSENS_KEYCHAIN" >/dev/null
unset password
security list-keychains -d user -s "$CONSENS_KEYCHAIN"
identity=$(security find-identity -v -p codesigning "$CONSENS_KEYCHAIN" | sed -n 's/.*"\(Developer ID Application: .* (LGQH8TJ4BQ)\)".*/\1/p')
if [[ -z "$identity" || "$identity" == *$'\n'* ]]; then
  echo "::error::Expected exactly one valid Developer ID Application certificate for the configured team."
  exit 1
fi
echo "::add-mask::$identity"
export CONSENS_SIGN_IDENTITY="$identity"
xcrun notarytool store-credentials "$CONSENS_NOTARY_PROFILE" --keychain "$CONSENS_KEYCHAIN" \
  --apple-id "$MAC_APPLE_ID" --password "$MAC_APP_PASSWORD" --team-id LGQH8TJ4BQ
unset MAC_APPLE_ID MAC_APP_PASSWORD
node scripts/build_desktop.mjs --pack --from-dmg test-image/*-mac-universal.dmg
echo "ready=true" >> "$GITHUB_OUTPUT"
echo "### Signed, notarized and verified. No download published." >> "$GITHUB_STEP_SUMMARY"
