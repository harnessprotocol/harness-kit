#!/usr/bin/env bash
# Run from the repository root. Never writes to the registry.
set -euo pipefail
mode=${1:?expected pack, status or wait}
version=${VERSION:?missing release version}
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[a-zA-Z0-9]+(\.[a-zA-Z0-9]+)*)?$ ]] || exit 1
registry=https://registry.npmjs.org
package=@harnessprotocol/cli
archive="harnessprotocol-cli-$version.tgz"
tag=latest
if [[ $version == *-* ]]; then tag=next; fi

integrity() {
  printf 'sha512-'
  openssl dgst -sha512 -binary "$1" | openssl base64 -A
}

# Return 2 only while waiting for publication. Never treat a registry outage
# or an unexpected package as permission to stage another copy.
status() {
  local metadata
  metadata=$(curl --fail --silent --show-error --max-time 30 --retry 2 "$registry/@harnessprotocol%2fcli") || return 1
  jq -e --arg name "$package" '.name == $name and (.versions | type == "object")' <<<"$metadata" >/dev/null || return 1
  jq -e --arg v "$version" '.versions | has($v)' <<<"$metadata" >/dev/null || return 2
  if ! jq -e --arg v "$version" --arg name "$package" --arg sri "${INTEGRITY:?missing integrity}" \
    '.versions[$v] | .name == $name and .version == $v and .dist.integrity == $sri' <<<"$metadata" >/dev/null; then
    echo "Registry package differs from the tested archive" >&2
    return 1
  fi
  jq -e --arg v "$version" --arg tag "$tag" '.["dist-tags"][$tag] == $v' <<<"$metadata" >/dev/null || return 3
}

smoke() {
  local file="$1"
  [[ "$(integrity "$file")" == "${INTEGRITY:?missing integrity}" ]] || { echo "Tarball integrity mismatch" >&2; return 1; }
  local tmp
  tmp=$(mktemp -d)
  (
    trap 'rm -rf -- "$tmp"' EXIT
    cd "$tmp"
    export HOME="$tmp" DO_NOT_TRACK=1 CI=true
    npm install --registry="$registry" --no-audit --no-fund --ignore-scripts "$file"
    cli="$tmp/node_modules/.bin/harness-kit"
    [[ "$("$cli" --version)" == "$version" ]]
    mkdir example && cd example
    cat > harness.yaml <<'PROFILE'
version: "1"
metadata: {name: smoke, description: Release smoke test}
instructions: {operational: Run the project tests.}
mcp-servers: {docs: {transport: stdio, command: demo}}
permissions: {tools: {deny: [Example]}}
PROFILE
    "$cli" validate harness.yaml
    "$cli" apply harness.yaml --target claude-code
    [[ ! -e CLAUDE.md && ! -e .mcp.json && ! -e .claude/settings.json ]]
    "$cli" apply harness.yaml --target claude-code --yes
    "$cli" check harness.yaml --target claude-code --json | jq -e \
      '.drifted == false and ([.changes[].kind] | sort == ["instruction","mcp-server","permissions"]) and all(.changes[]; .status == "ok")'
    "$cli" rollback --yes
    [[ ! -e CLAUDE.md && ! -e .mcp.json && ! -e .claude/settings.json ]]
  )
}

case "$mode" in
  pack)
    npm pack ./apps/cli/npm-dist --ignore-scripts --silent
    INTEGRITY=$(integrity "$archive")
    smoke "$PWD/$archive"
    echo "integrity=$INTEGRITY" >> "${GITHUB_OUTPUT:?}"
    ;;
  status)
    status
    ;;
  wait)
    for attempt in {1..60}; do
      if status; then
        npm pack --registry="$registry" --prefer-online --ignore-scripts --silent "$package@$version"
        smoke "$PWD/$archive"
        exit 0
      else
        code=$?
        [[ $code == 2 || $code == 3 ]] || exit "$code"
      fi
      echo "Waiting for maintainer approval and $package@$version on $tag ($attempt/60)"
      sleep 30
    done
    echo "Registry approval timed out. Check npm before rerunning the failed job." >&2
    exit 1
    ;;
  *) echo "Unknown release check" >&2; exit 1 ;;
esac
