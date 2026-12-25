#!/usr/bin/env bash
# The iPhone app for a Dorks simulator (simulator_install), compiled by GitHub's macOS runner ("iPhone: native compile"), not EAS.
# Reuses the run for this commit, else starts one, waits for it and downloads the app. The last line printed is its path.
set -euo pipefail

workflow=ios-native.yml
artifact=ios-simulator-app
branch="$(git branch --show-current)"
sha="$(git rev-parse HEAD)"
[[ -n "$branch" ]] || { echo "Check out a branch first." >&2; exit 1; }
if [[ "$(git ls-remote origin "refs/heads/$branch" | cut -f1)" != "$sha" ]]; then
  echo "Push $branch first: the runner builds the pushed commit." >&2
  exit 1
fi
[[ -z "$(git status --porcelain)" ]] || echo "Uncommitted changes are not in this build." >&2

# A queued, running or successful run for this commit. Failed, cancelled and approval-blocked runs do not count.
find_run() {
  gh run list --workflow "$workflow" --commit "$sha" --limit 20 --json databaseId,status,conclusion \
    --jq '[.[] | select(.status != "completed" or .conclusion == "success")][0].databaseId // empty'
}

run="$(find_run)"
if [[ -z "$run" ]]; then
  gh workflow run "$workflow" --ref "$branch" >&2
  for _ in {1..20}; do
    sleep 3
    run="$(find_run)"
    [[ -z "$run" ]] || break
  done
  [[ -n "$run" ]] || { echo "The build did not start. See: gh run list --workflow $workflow" >&2; exit 1; }
fi

echo "Building in run $run: $(gh run view "$run" --json url --jq .url)" >&2
gh run watch "$run" --exit-status --interval 30 >/dev/null
out="$(mktemp -d)"
gh run download "$run" --name "$artifact" --dir "$out"
echo "$out/Dorks-simulator.tar.gz"
