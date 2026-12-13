#!/usr/bin/env bash
# Submit a file to Apple's notary service and wait for the verdict.
#
#   scripts/macos-notarize.sh [--staple] <file.dmg|file.zip|file.pkg>
#
# Reads the App Store Connect API key from APPLE_API_KEY (key ID),
# APPLE_API_ISSUER (issuer ID) and APPLE_API_KEY_PATH (the .p8 file).
# Exits non-zero unless the submission is Accepted; on rejection it prints
# Apple's log, which names each problem. --staple attaches the ticket to the
# file afterwards (works for .dmg, .pkg and .app, not for a zip or bare binary).
set -euo pipefail

staple=false
if [[ "${1:-}" == "--staple" ]]; then
  staple=true
  shift
fi
file="${1:?usage: macos-notarize.sh [--staple] <file>}"
: "${APPLE_API_KEY:?APPLE_API_KEY is not set}"
: "${APPLE_API_ISSUER:?APPLE_API_ISSUER is not set}"
: "${APPLE_API_KEY_PATH:?APPLE_API_KEY_PATH is not set}"

auth=(--key "$APPLE_API_KEY_PATH" --key-id "$APPLE_API_KEY" --issuer "$APPLE_API_ISSUER")

echo "Submitting $(basename "$file") for notarization..."
result="$(xcrun notarytool submit "$file" "${auth[@]}" --wait --timeout 45m --output-format json)"
id="$(plutil -extract id raw -o - - <<<"$result")"
status="$(plutil -extract status raw -o - - <<<"$result")"
echo "Submission $id: $status"

if [[ "$status" != "Accepted" ]]; then
  echo "::error::Notarization of $(basename "$file") ended as '$status'"
  xcrun notarytool log "$id" "${auth[@]}" || true
  exit 1
fi

if $staple; then
  xcrun stapler staple "$file"
  xcrun stapler validate "$file"
fi
