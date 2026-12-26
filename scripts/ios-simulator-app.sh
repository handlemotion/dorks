#!/usr/bin/env bash
# The iPhone app for a Dorks simulator (simulator_install). The last line printed is its path.
# A compiled app with this checkout's native side (ios-simulator-key.mjs) is reused with this checkout's JavaScript put in, on this
# machine, in about a minute: uncommitted changes included, nothing to push. Only a native side nobody compiled yet needs GitHub's macOS
# runner ("iPhone: native compile"): the script starts that run, says how to sleep until it ends, and exits 75. --wait blocks instead.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

workflow=ios-native.yml
key="$(node scripts/ios-simulator-key.mjs)"
[[ "$key" =~ ^[0-9a-f]{20}$ ]] || { echo "Could not work out the native key." >&2; exit 1; }
artifact="ios-simulator-app-$key"
cache="${XDG_CACHE_HOME:-$HOME/.cache}/dorks/$artifact"

# The newest kept build of this native side, from this repository's own branches (never a fork's).
find_artifact() {
  gh api "repos/{owner}/{repo}/actions/artifacts?name=$artifact&per_page=100" \
    --jq '[.artifacts[] | select(.expired | not) | select(.workflow_run.head_repository_id == .workflow_run.repository_id)][0].id // empty'
}

# A run under way that will leave that build: the key is in the name of the runs this script starts.
find_run() {
  gh run list --workflow "$workflow" --limit 50 --json databaseId,status,displayTitle \
    --jq "[.[] | select(.status != \"completed\") | select(.displayTitle | endswith(\"$key\"))][0].databaseId // empty"
}

compile() {
  local run branch
  run="$(find_run)"
  if [[ -z "$run" ]]; then
    branch="$(git branch --show-current)"
    [[ -n "$branch" ]] || { echo "This native side needs a macOS build: check out a branch first." >&2; exit 1; }
    if [[ -n "$(git status --porcelain)" || "$(git ls-remote origin "refs/heads/$branch" | cut -f1)" != "$(git rev-parse HEAD)" ]]; then
      echo "This native side needs a macOS build, which compiles the pushed commit: commit and push $branch first." >&2
      exit 1
    fi
    gh workflow run "$workflow" --ref "$branch" -f "key=$key" >&2
    for _ in {1..20}; do
      sleep 3
      run="$(find_run)"
      [[ -z "$run" ]] || break
    done
    [[ -n "$run" ]] || { echo "The build did not start. See: gh run list --workflow $workflow" >&2; exit 1; }
  fi
  local url
  url="$(gh run view "$run" --json url --jq .url)"
  if [[ "${1:-}" != --wait ]]; then
    echo "The native side changed, so GitHub's macOS runner is compiling it: $url" >&2
    echo "Do not wait or poll. Finish what else you can, then call the dorks run_wait tool with that URL and end your turn:" >&2
    echo "you sleep for free and are woken when it ends. Then run this again, which takes about a minute." >&2
    echo "Without run_wait: run this with --wait in the background." >&2
    exit 75
  fi
  echo "Compiling in $url" >&2
  gh run watch "$run" --exit-status --interval 60 >/dev/null
}

if [[ ! -d "$cache/Dorks.app" ]]; then
  id="$(find_artifact)"
  if [[ -z "$id" ]]; then
    compile "${1:-}"
    id="$(find_artifact)"
    [[ -n "$id" ]] || { echo "The build left no $artifact." >&2; exit 1; }
  fi
  mkdir -p "$(dirname "$cache")"
  part="$(mktemp -d "$cache.XXXXXX")"
  gh api "repos/{owner}/{repo}/actions/artifacts/$id/zip" >"$part/app.zip"
  unzip -q "$part/app.zip" -d "$part"
  tar -xzf "$part/Dorks-simulator.tar.gz" -C "$part"
  rm "$part/app.zip" "$part/Dorks-simulator.tar.gz"
  rm -rf "$cache"
  mv "$part" "$cache"
fi

# What Xcode's bundle phases do (react-native-xcode.sh, expo-constants, expo-updates), into a copy of the compiled app.
echo "Putting this checkout's JavaScript into the compiled app $key" >&2
out="$(mktemp -d)"
cp -R "$cache/Dorks.app" "$out/"
app="$out/Dorks.app"
modules="$PWD/node_modules"
case "$(uname -s)" in Darwin) hermes=osx-bin ;; *) hermes=linux64-bin ;; esac
trap 'tail -40 "$out/log" >&2' ERR
{
  cd apps/mobile
  export NODE_ENV=production
  pnpm prepare:thread
  rm -rf "$app/assets"
  npx expo export:embed --platform ios --dev false --minify false --entry-file "$modules/expo-router/entry.js" \
    --bundle-output "$out/main.js" --assets-dest "$app"
  "$modules/hermes-compiler/hermesc/$hermes/hermesc" -emit-binary -max-diagnostic-width=80 -O -out "$out/main.jsbundle" "$out/main.js"
  node "$modules/expo-constants/scripts/getAppConfig.js" "$PWD" "$app/EXConstants.bundle"
  node "$modules/expo-updates/utils/build/createUpdatesResources.js" ios "$PWD" "$app/EXUpdates.bundle" all "$modules/expo-router/entry.js" production
} >"$out/log" 2>&1
trap - ERR
# Hermes refuses bytecode of another version at launch: the first 12 bytes are its magic and version.
cmp -s -n 12 "$out/main.jsbundle" "$app/main.jsbundle" || { echo "This hermesc writes another bytecode version than the compiled app runs." >&2; exit 1; }
mv "$out/main.jsbundle" "$app/main.jsbundle"
tar -czf "$out/Dorks-simulator.tar.gz" -C "$out" Dorks.app
rm -rf "$app" "$out/main.js"
echo "$out/Dorks-simulator.tar.gz"
