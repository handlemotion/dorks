#!/usr/bin/env bash
set -euo pipefail

# Run inside a fresh Boat sandbox, by hand (docs/boat.md) or by the app's "Prepare Boat" build (apps/server/src/services/snapshot.ts),
# which uploads this script and the bridge bundle to $HOME first. Optional: DORKS_BUNDLE_ID is recorded in the image.
# Boat sandboxes are Ubuntu 24.04 on x86_64 (https://docs.boat.dev/machines/tools), which the pinned downloads below assume.
test "$(uname -m)" = x86_64
test -f "$HOME/dorks-bridge.mjs"
node -e 'const [major, minor] = process.versions.node.split(".").map(Number); process.exit(major > 22 || (major === 22 && minor >= 18) ? 0 : 1)'
sudo install -m 0755 "$HOME/dorks-bridge.mjs" /usr/local/bin/dorks-bridge
sudo ln -sf dorks-bridge /usr/local/bin/dorks
sudo npm install -g @openai/codex@0.166.0
# Pinned so the agent offers the current models by version (Opus 5.6, Sonnet 5.6, Fable 5.2, Haiku 5.5), not the image's older CLI.
# The CLI decides what `opus` and `sonnet` run: bump it whenever packages/shared/src/claudeModels.ts gets a new version.
# 2.1.330 or later: the first that turns on Code Mode in claude -p (from the env block of --settings).
sudo npm install -g @anthropic-ai/claude-code@2.1.355
# OpenCode, the third agent (infra/bridge/src/opencode.ts): pinned for its server API (`opencode serve`, /session, /event).
sudo npm install -g opencode-ai@1.19.5
# Antigravity CLI (agy), the fourth agent (infra/bridge/src/antigravity.ts). Google's installer (checksum-verified, latest only: it has no
# version pin) puts it in ~/.local/bin; it goes beside the others so the sandbox's agent user finds it. Verified live with 1.5.14.
curl -fsSL https://antigravity.google/cli/install.sh | bash
sudo install -m 0755 "$HOME/.local/bin/agy" /usr/local/bin/agy

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
cd "$work"

curl -fsSL -o gh.tgz https://github.com/cli/cli/releases/download/v2.102.0/gh_2.102.0_linux_amd64.tar.gz
echo "bb766f710eef8ede859c18578c72c327597cd4c8a85b06001b1f3843c6019386  gh.tgz" | sha256sum -c -
tar -xzf gh.tgz --strip-components=1
sudo install -m 0755 bin/gh /usr/bin/gh

curl -fsSL -o gh-stack https://github.com/github/gh-stack/releases/download/v0.2.0/linux-amd64
echo "577065033b49d4505730ea0ad43ab1b0374b0d9b1308e9765647a6aa8eba3cb7  gh-stack" | sha256sum -c -
extension="$HOME/.local/share/gh/extensions/gh-stack"
mkdir -p "$extension"
install -m 0755 gh-stack "$extension/gh-stack"
printf 'owner: github\nname: gh-stack\nhost: github.com\ntag: v0.2.0\nispinned: true\n' > "$extension/manifest.yml"

sudo ln -sf dorks-bridge /usr/local/bin/gh

git --version
claude --version
test "$(claude --version | cut -d" " -f1)" = 2.1.355
codex --version
test "$(opencode --version)" = 1.19.5
agy --version
test "$(command -v gh)" = /usr/local/bin/gh
/usr/bin/gh --version
gh stack --help >/dev/null
dorks --help >/dev/null
command -v flock >/dev/null
if [ -n "${DORKS_BUNDLE_ID:-}" ]; then
  printf '%s\n' "$DORKS_BUNDLE_ID" | sudo tee /usr/local/share/dorks-bundle-id >/dev/null
fi
# The npm cache the installs above left: 700 MB that every new box would download while its worker waits to start.
sudo rm -rf /root/.npm/_cacache
rm "$HOME/dorks-bridge.mjs" "$HOME/boat-install.sh"
