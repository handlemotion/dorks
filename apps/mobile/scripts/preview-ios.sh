#!/usr/bin/env bash
set -euo pipefail

if [[ "${1:-}" == "--help" ]]; then
  echo "Usage: pnpm ios:preview [Metro port, default 8081]"
  exit
fi

port="${1:-8081}"
if [[ "$#" -gt 1 || ! "$port" =~ ^[1-9][0-9]{0,4}$ ]] || (( port > 65535 )); then
  echo "Supply one Metro port between 1 and 65535." >&2
  exit 1
fi

for command in curl jq; do
  command -v "$command" >/dev/null || { echo "Install $command to run the iOS preview." >&2; exit 1; }
done

eas=(npx --yes eas-cli@27.11.0)
access="$("${eas[@]}" simulator:availability --json)"
if ! jq -e '.available' <<< "$access" >/dev/null; then
  echo "Expo Simulators is unavailable for $(jq -r '.accountName' <<< "$access"). $(jq -r '.billingUrl // empty' <<< "$access")" >&2
  exit 1
fi

pnpm prepare:thread
fingerprint="$("${eas[@]}" fingerprint:generate --platform ios --build-profile simulator --json --non-interactive \
  | sed -n '/^{/,$p' | jq -er '.hash | select(test("^[0-9a-f]{40}$"))')"
builds="$("${eas[@]}" build:list --platform ios --build-profile simulator --runtime-version "$fingerprint" \
  --status finished --limit 1 --json --non-interactive)"
build_id="$(jq -r '.[0].id // empty' <<< "$builds")"
if [[ -z "$build_id" ]]; then
  echo "No simulator build for $fingerprint. Run pnpm build:simulator, then rerun the preview." >&2
  exit 1
fi

local_url="http://127.0.0.1:$port"
if curl --silent --max-time 1 --output /dev/null "$local_url/status"; then
  echo "Port $port already answers HTTP. Pass a free port." >&2
  exit 1
fi

pnpm exec expo start --dev-client --tunnel --port "$port" &
metro_pid=$!
node scripts/watch-thread.mjs &
watch_pid=$!
session_id=""
cleanup() {
  kill "$metro_pid" "$watch_pid" 2>/dev/null || true
  if [[ -n "$session_id" ]]; then
    "${eas[@]}" simulator:stop --id "$session_id" --non-interactive
  fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

metro_url=""
for (( attempt = 0; attempt < 60; attempt++ )); do
  kill -0 "$metro_pid" 2>/dev/null || break
  if manifest="$(curl --fail --silent --max-time 3 -H 'expo-platform: ios' -H 'accept: application/json' "$local_url/")"; then
    metro_url="$(jq -r '.launchAsset.url // "" | capture("^(?<origin>https://[^/]+)") | .origin' <<< "$manifest")"
    [[ -z "$metro_url" ]] || break
  fi
  sleep 1
done
if [[ -z "$metro_url" ]]; then
  echo "Metro did not publish an HTTPS tunnel." >&2
  exit 1
fi

launch="exp+dorks://?__expo_url=$(jq -rn --arg url "$metro_url" '$url | @uri')&__expo_disable_onboarding=1&__expo_disable_fab=1&__expo_disable_auto_launch=1"
session="$("${eas[@]}" simulator:start --platform ios --type agent-device --build-id "$build_id" \
  --open-url "$launch" --name "Dorks iOS preview" --json --out-config-type env --max-duration-minutes 30)"
session_id="$(jq -er '.id' <<< "$session")"
echo "Preview: $(jq -er '.remoteConfig.webPreviewUrl // .deviceRunSessionUrl' <<< "$session")"
echo "Session: $session_id"
echo "Stop this command when done to close the simulator session and Metro."
wait "$metro_pid"
