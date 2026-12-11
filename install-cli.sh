#!/bin/sh
# Installs the standalone harness-kit CLI binary (no Node.js needed).
#
#   curl -fsSL https://raw.githubusercontent.com/harnessprotocol/harness-kit/main/install-cli.sh | sh
#
# Picks the build for this machine: macOS (Apple silicon or Intel) or Linux
# (x64 or arm64). Checks the download against the release's SHA256SUMS.
#
# Environment:
#   HARNESS_KIT_VERSION      Release tag to install, e.g. v0.15.0, or "nightly".
#                            Default: the latest release.
#   HARNESS_KIT_INSTALL_DIR  Where to put the binary. Default: ~/.local/bin
#   HARNESS_KIT_DOWNLOAD_URL Directory URL holding the tarballs and SHA256SUMS,
#                            for a mirror or a test. Default: the GitHub release.

set -eu

REPO="harnessprotocol/harness-kit"
INSTALL_DIR="${HARNESS_KIT_INSTALL_DIR:-$HOME/.local/bin}"

fail() { echo "install-cli: $*" >&2; exit 1; }

case "$(uname -s)" in
  Darwin) os=darwin ;;
  Linux) os=linux ;;
  *) fail "unsupported OS $(uname -s). Use npm install -g @harnessprotocol/cli instead." ;;
esac
case "$(uname -m)" in
  arm64 | aarch64) arch=arm64 ;;
  x86_64 | amd64) arch=x64 ;;
  *) fail "unsupported CPU $(uname -m). Use npm install -g @harnessprotocol/cli instead." ;;
esac
target="${os}-${arch}"

tag="${HARNESS_KIT_VERSION:-}"
if [ -z "$tag" ]; then
  # The /releases/latest redirect names the tag without using the rate-limited API.
  tag="$(curl -fsSLI -o /dev/null -w '%{url_effective}' "https://github.com/${REPO}/releases/latest")"
  tag="${tag##*/}"
  [ -n "$tag" ] && [ "$tag" != "latest" ] || fail "could not find the latest release"
fi

asset="harness-kit-${tag}-${target}.tar.gz"
base="${HARNESS_KIT_DOWNLOAD_URL:-https://github.com/${REPO}/releases/download/${tag}}"

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

echo "Downloading ${asset}"
curl -fsSL "${base}/${asset}" -o "${tmp}/${asset}" \
  || fail "${tag} has no ${target} build (${base}/${asset})"
curl -fsSL "${base}/SHA256SUMS" -o "${tmp}/SHA256SUMS" \
  || fail "${tag} has no SHA256SUMS, so the download cannot be checked. Install with Homebrew, or pick a newer release."

expected="$(awk -v f="$asset" '$2 == f || $2 == "*" f { print $1 }' "${tmp}/SHA256SUMS")"
[ -n "$expected" ] || fail "${asset} is not listed in SHA256SUMS"
if command -v sha256sum >/dev/null 2>&1; then
  actual="$(sha256sum "${tmp}/${asset}" | awk '{print $1}')"
else
  actual="$(shasum -a 256 "${tmp}/${asset}" | awk '{print $1}')"
fi
[ "$expected" = "$actual" ] || fail "checksum mismatch for ${asset}"

tar -xzf "${tmp}/${asset}" -C "$tmp" harness-kit
mkdir -p "$INSTALL_DIR"
mv "${tmp}/harness-kit" "${INSTALL_DIR}/harness-kit"
chmod 755 "${INSTALL_DIR}/harness-kit"
# `harness` is a shorter alias for the same binary.
ln -sf harness-kit "${INSTALL_DIR}/harness"

echo "Installed harness-kit ${tag} (${target}) to ${INSTALL_DIR}"
case ":${PATH}:" in
  *":${INSTALL_DIR}:"*) ;;
  *) echo "Add ${INSTALL_DIR} to your PATH to run it." ;;
esac
