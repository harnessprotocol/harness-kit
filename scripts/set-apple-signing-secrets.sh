#!/usr/bin/env bash
# Store the Apple signing and notarization secrets in GitHub Actions.
#
#   scripts/set-apple-signing-secrets.sh <developer-id.p12> <AuthKey_KEYID.p8>
#
# Prompts for the .p12 password (hidden) and the App Store Connect issuer ID.
# Every value goes straight from the file or the prompt to `gh secret set`
# on stdin: nothing is echoed, written to disk or passed as an argument.
# See docs/macos-signing.md for how to make the two files.
set -euo pipefail

REPO="${REPO:-harnessprotocol/harness-kit}"
p12="${1:?usage: set-apple-signing-secrets.sh <developer-id.p12> <AuthKey_KEYID.p8>}"
p8="${2:?usage: set-apple-signing-secrets.sh <developer-id.p12> <AuthKey_KEYID.p8>}"

[[ -f "$p12" ]] || { echo "No such file: $p12" >&2; exit 1; }
[[ -f "$p8" ]] || { echo "No such file: $p8" >&2; exit 1; }

key_id="$(basename "$p8" .p8)"
key_id="${key_id#AuthKey_}"
if [[ ! "$key_id" =~ ^[A-Z0-9]{10}$ ]]; then
  echo "Can't read the key ID from '$(basename "$p8")'. Keep Apple's file name, AuthKey_<KEYID>.p8." >&2
  exit 1
fi
grep -q 'BEGIN PRIVATE KEY' "$p8" || { echo "$p8 is not an App Store Connect .p8 key" >&2; exit 1; }

read -rsp "Password of $(basename "$p12"): " p12_password
echo
read -rp "App Store Connect issuer ID (Users and Access > Integrations, above the key list): " issuer
[[ "$issuer" =~ ^[0-9a-f-]{36}$ ]] || { echo "That doesn't look like an issuer ID (a UUID)." >&2; exit 1; }

# Import the .p12 into a throwaway keychain, the same way CI does, to prove the
# password opens it and that it holds a Developer ID Application identity
# (certificate plus private key). Only the identity's name is printed.
check_dir="$(mktemp -d)"
check_kc="$check_dir/check.keychain-db"
check_kc_pw="$(openssl rand -hex 16)"
cleanup() { security delete-keychain "$check_kc" 2>/dev/null || true; rm -rf "$check_dir"; }
trap cleanup EXIT
security create-keychain -p "$check_kc_pw" "$check_kc"
if ! security import "$p12" -k "$check_kc" -P "$p12_password" -f pkcs12 >/dev/null 2>&1; then
  echo "Could not open $(basename "$p12") with that password." >&2
  exit 1
fi
identity="$(security find-identity -p codesigning "$check_kc" \
  | sed -n 's/.*"\(Developer ID Application: [^"]*\)".*/\1/p' | head -1)"
if [[ -z "$identity" ]]; then
  echo "$(basename "$p12") holds no Developer ID Application certificate with its private key." >&2
  exit 1
fi
echo "Identity: $identity"
cleanup
trap - EXIT

gh auth status >/dev/null 2>&1 || { echo "Run 'gh auth login' first." >&2; exit 1; }

base64 -i "$p12" | tr -d '\n' | gh secret set APPLE_CERTIFICATE --repo "$REPO"
printf '%s' "$p12_password" | gh secret set APPLE_CERTIFICATE_PASSWORD --repo "$REPO"
printf '%s' "$key_id" | gh secret set APPLE_API_KEY --repo "$REPO"
printf '%s' "$issuer" | gh secret set APPLE_API_ISSUER --repo "$REPO"
gh secret set APPLE_API_PRIVATE_KEY --repo "$REPO" < "$p8"
unset p12_password

echo
echo "Set on $REPO:"
gh secret list --repo "$REPO" | grep '^APPLE_' || true
echo
echo "Next: keep both files in your password manager, then delete them here."
