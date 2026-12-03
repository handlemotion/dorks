#!/usr/bin/env bash
set -euo pipefail

: "${EXPO_TOKEN:?Sync EXPO_TOKEN from Doppler dorks/ci}"
: "${EAS_CLI:?Set EAS_CLI to the pinned EAS CLI package}"

# The CLI writes an environment banner ahead of the JSON.
fingerprint="$(npx --yes "$EAS_CLI" fingerprint:generate --platform ios --environment production --json --non-interactive \
  | sed -n '/^{/,$p' | jq -er '.hash | select(test("^[0-9a-f]{40}$"))')"
version="$(node -p 'require("./package.json").version')"
tag="ios-runtime-$version-$fingerprint"

target=testflight
# A tag records an upload to Apple for this version and runtime.
if [[ "${FORCE_TESTFLIGHT:-}" != true ]] && gh api "repos/${GITHUB_REPOSITORY:-handlemotion/dorks}/git/ref/tags/$tag" > /dev/null 2>&1; then
  target=update
fi

printf 'target=%s\ntag=%s\ncommit=%s\n' "$target" "$tag" "$(git rev-parse HEAD)"
