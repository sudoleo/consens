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
team=$(cat desktop/mac/team.txt)
[[ "$team" =~ ^[A-Z0-9]{10}$ ]] || exit 1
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
# A .p12 export can include an intermediate. The two Apple issuers have the same common name.
g2=f16cd3c54c7f83cea4bf1a3e6a0819c8aaa8e4a1528fd144715f350643d2df3a
if ! security find-certificate -a -Z "$CONSENS_KEYCHAIN" | grep -iq "$g2"; then
  curl --fail --silent --show-error https://www.apple.com/certificateauthority/DeveloperIDG2CA.cer -o "$private/g2.cer"
  echo "$g2  $private/g2.cer" | shasum -a 256 -c -
  security import "$private/g2.cer" -k "$CONSENS_KEYCHAIN"
fi
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$password" "$CONSENS_KEYCHAIN" >/dev/null
unset password
security list-keychains -d user -s "$CONSENS_KEYCHAIN"
identity=$(security find-identity -v -p codesigning "$CONSENS_KEYCHAIN" | sed -n 's/.*"\(Developer ID Application: .* ('"$team"')\)".*/\1/p')
if [[ -z "$identity" || "$identity" == *$'\n'* ]]; then
  echo "::error::Expected exactly one valid Developer ID Application certificate for the configured team."
  exit 1
fi
echo "::add-mask::$identity"
export CONSENS_SIGN_IDENTITY="$identity"
issuer=$(security find-certificate -c "$identity" -p "$CONSENS_KEYCHAIN" | openssl x509 -noout -issuer -nameopt RFC2253)
if [[ "$issuer" != *",OU=G2,"* ]]; then
  echo "::error::Choose a Developer ID Application certificate issued by G2."
  exit 1
fi
xcrun notarytool store-credentials "$CONSENS_NOTARY_PROFILE" --keychain "$CONSENS_KEYCHAIN" \
  --apple-id "$MAC_APPLE_ID" --password "$MAC_APP_PASSWORD" --team-id "$team"
unset MAC_APPLE_ID MAC_APP_PASSWORD
node scripts/build_desktop.mjs --pack --from-dmg test-image/*-mac-universal.dmg
echo "ready=true" >> "$GITHUB_OUTPUT"
echo "### Signed, notarized and verified. No download published." >> "$GITHUB_STEP_SUMMARY"
