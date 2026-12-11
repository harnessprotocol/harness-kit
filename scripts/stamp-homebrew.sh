#!/usr/bin/env bash
# stamp-homebrew.sh --version <v> --label <label> --assets <dir> --formula <file> [--cask <file>]
#
# Stamps a Homebrew formula (and optionally the desktop cask) in place with a
# version and the sha256 of each built asset. Used by release.yml and
# nightly.yml on copies of homebrew/ before they are pushed to the tap.
#
# Formula: each per-platform `sha256 "..." # <target>` line gets the sha256 of
#   <assets>/harness-kit-<label>-<target>.tar.gz.
# Cask: its first `sha256` line gets the sha256 of
#   <assets>/HarnessKit-<label>-darwin-arm64.dmg.
#
# Fails if an asset is missing or a target's line is not found exactly once,
# so a formula can never ship with a placeholder checksum.
set -euo pipefail

TARGETS=(darwin-arm64 darwin-x64 linux-x64 linux-arm64)
VERSION="" LABEL="" ASSETS="" FORMULA="" CASK=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --version) VERSION="$2"; shift 2 ;;
    --label) LABEL="$2"; shift 2 ;;
    --assets) ASSETS="$2"; shift 2 ;;
    --formula) FORMULA="$2"; shift 2 ;;
    --cask) CASK="$2"; shift 2 ;;
    *) echo "Unknown argument: $1" >&2; exit 2 ;;
  esac
done
for v in VERSION LABEL ASSETS FORMULA; do
  if [[ -z "${!v}" ]]; then
    echo "Missing --$(echo "$v" | tr '[:upper:]' '[:lower:]')" >&2
    exit 2
  fi
done

sha_of() {
  local file="$1"
  if [[ ! -f "$file" ]]; then
    echo "Missing asset: $file" >&2
    exit 1
  fi
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$file" | awk '{print $1}'
  else
    shasum -a 256 "$file" | awk '{print $1}'
  fi
}

# Replace the first `version "..."` line.
stamp_version() {
  local file="$1"
  awk -v ver="$VERSION" '
    !done && /^  version "/ { sub(/"[^"]*"/, "\"" ver "\""); done=1 }
    { print }
    END { if (!done) exit 3 }
  ' "$file" > "$file.tmp" || { echo "No version line in $file" >&2; rm -f "$file.tmp"; exit 1; }
  mv "$file.tmp" "$file"
}

stamp_version "$FORMULA"
for target in "${TARGETS[@]}"; do
  sha="$(sha_of "$ASSETS/harness-kit-${LABEL}-${target}.tar.gz")"
  count="$(grep -cE "sha256 \"[^\"]*\" # ${target}\$" "$FORMULA" || true)"
  if [[ "$count" != "1" ]]; then
    echo "Expected one 'sha256 ... # ${target}' line in $FORMULA, found ${count}" >&2
    exit 1
  fi
  awk -v sha="$sha" -v target="$target" '
    $0 ~ ("sha256 \"[^\"]*\" # " target "$") { sub(/"[^"]*"/, "\"" sha "\"") }
    { print }
  ' "$FORMULA" > "$FORMULA.tmp"
  mv "$FORMULA.tmp" "$FORMULA"
  echo "  $FORMULA: $target $sha"
done

if [[ -n "$CASK" ]]; then
  sha="$(sha_of "$ASSETS/HarnessKit-${LABEL}-darwin-arm64.dmg")"
  stamp_version "$CASK"
  # Only the sha256 line: the url line also holds quotes.
  awk -v sha="$sha" '
    /^  sha256 "/ && !done { sub(/"[^"]*"/, "\"" sha "\""); done=1 }
    { print }
  ' "$CASK" > "$CASK.tmp"
  mv "$CASK.tmp" "$CASK"
  echo "  $CASK: darwin-arm64 $sha"
fi

if grep -q '"0\{64\}"' "$FORMULA" ${CASK:+"$CASK"}; then
  echo "A placeholder sha256 is still present" >&2
  exit 1
fi
