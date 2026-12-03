#!/usr/bin/env bash
set -euo pipefail

: "${EXPO_TOKEN:?Sync EXPO_TOKEN from Doppler dorks/ci}"
: "${EAS_CLI:?Set EAS_CLI to the pinned EAS CLI package}"

# The CLI writes an environment banner ahead of the JSON.
fingerprint="$(npx --yes "$EAS_CLI" fingerprint:generate --platform ios --environment production --json --non-interactive \
  | sed -n '/^{/,$p' | jq -er '.hash | select(test("^[0-9a-f]{40}$"))')"
builds="$(npx --yes "$EAS_CLI" build:list --platform ios --build-profile production --distribution store \
  --channel production --runtime-version "$fingerprint" --status finished --limit 50 --json --non-interactive)"

target=testflight
build_id=
# Binaries built on GitHub's runners (eas build --local) are not in EAS's build list; the iOS workflow tags their runtime once Apple has them.
if [ -n "${GH_TOKEN:-}" ] && gh api "repos/${GITHUB_REPOSITORY:-handlemotion/dorks}/git/ref/tags/ios-runtime-$fingerprint" > /dev/null 2>&1; then
  target=update
elif [ "$(jq -er 'length' <<< "$builds")" -gt 0 ]; then
  submissions="$(npx --yes "$EAS_CLI" submit:list --platform ios --status finished --limit 50 --json --non-interactive)"
  # EAS can finish a build whose upload failed. Updates need a compatible binary that made it to Apple.
  build_ids="$(jq -c '[.[].id]' <<< "$builds")"
  submitted_build="$(jq -r --argjson ids "$build_ids" '
    first(.[] | .submittedBuild.id | select(. as $id | $ids | index($id))) // ""
  ' <<< "$submissions")"
  if [ -n "$submitted_build" ]; then
    target=update
  else
    commit="$(git rev-parse HEAD)"
    build_id="$(jq -r --arg commit "$commit" '
      first(.[] | select(.gitCommitHash == $commit) | .id) // ""
    ' <<< "$builds")"
  fi
fi

printf 'target=%s\nbuild_id=%s\nfingerprint=%s\n' "$target" "$build_id" "$fingerprint"
