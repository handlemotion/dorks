# Base snapshot

Every cloud session's sandbox starts from a **base snapshot**: Boat's image plus what `boat-install.sh` adds. The
[Cloud release tools](../../apps/cloud/README.md#production-release) build it on Dorks' Boat account from a public workspace commit.
They upload that commit's bridge bundle and installer to a build sandbox, run the installer, save the snapshot as
`dorks-cloud-<commit>-<installer>`, and verify that teams can boot from its share. The installer records
`DORKS_BUNDLE_ID` in `/usr/local/share/dorks-bundle-id` when supplied.

A box runs the bridge its image holds, so a bridge change reaches cloud sessions with the next snapshot. Sandboxes that already exist
keep their filesystem; only new ones pick up a new snapshot. Local sessions on the Mac do not use it.

The snapshot must contain:

| Needed | Why |
|---|---|
| Node.js ≥ 22.18 (Boat's image has it) | runs the bridge and Claude Code |
| `git` | clone/branch/commit/push (the bridge sets up credentials) |
| Claude Code CLI (`claude`) | the default agent (Boat's image has it) |
| Codex CLI (`codex`), pinned | the OpenAI agent, signed in with an access token from the org's ChatGPT sign-in |
| OpenCode (`opencode`), pinned | the OpenCode agent (`infra/bridge/src/opencode.ts`) |
| Antigravity CLI (`agy`) | the Gemini agent (`infra/bridge/src/antigravity.ts`); Google's installer, checksum-verified |
| `dorks-bridge` on `PATH` | `pnpm --filter @dorks/bridge build` makes one self-contained `infra/bridge/dist/cli.mjs`, installed as `/usr/local/bin/dorks-bridge` |
| `dorks` on `PATH` | the agent's CLI (`dorks pr sub\|unsub\|list`). A symlink `/usr/local/bin/dorks → dorks-bridge`; the binary picks its role from the name it is invoked as |
| `gh` (GitHub CLI), pinned | the real one is installed at `/usr/bin/gh` |
| `gh` **shim** ahead of it | a symlink `/usr/local/bin/gh → dorks-bridge`. It supplies a GitHub token from the bridge, runs `/usr/bin/gh` with it in `GH_TOKEN`, and auto-subscribes the session to PRs it creates ([docs/autonomy.md](../../docs/autonomy.md)). **`/usr/local/bin` must come before `/usr/bin` on the PATH of the user that runs the agent** |
| `gh stack` extension ([github/gh-stack](https://github.com/github/gh-stack)), pinned | stacked PRs. Installed by placing the release binary and a `manifest.yml` under `~/.local/share/gh/extensions/gh-stack/`; needs gh ≥ 2.90 |
| `flock` | the bridge is started under a lock |

The snapshot must **not** contain secrets: no Anthropic key, GitHub token, `DORK_ID` or `BRIDGE_SECRET`. Create the build sandbox with
`--no-env` and do not sign in to any agent in it. The installer is x86_64 only, which is what every Boat sandbox is.

Extra tools, variables or pre-cloned repositories belong in a [build](../../docs/builds.md): its own saved snapshot layered on this one.
Variables every session needs are the org's shared variables. Builds made on an earlier base snapshot show as out of date until they
are rebuilt.

## Building one by hand

A team can use its own snapshot instead of Dorks' by setting the org's `BOAT_SNAPSHOT` to its name or a share code. It works if it
matches the table above. From a checkout with the [Boat CLI](https://docs.boat.dev) logged in:

```sh
pnpm --filter @dorks/bridge build
boat new --type default --no-env --no-auto-stop     # prints <build-id>
boat scp infra/bridge/dist/cli.mjs <build-id>:dorks-bridge.mjs
boat scp infra/snapshot/boat-install.sh <build-id>:boat-install.sh
boat exec <build-id> -- bash boat-install.sh
boat snapshot <build-id> dorks-base-YYYYMMDD
```

Wait until the snapshot reports `ready`, and check that the build sandbox holds no secrets before you save. Delete the build sandbox once
the snapshot is ready so it stops billing.

## Bumping a pinned tool

Change the version and the checksum in `boat-install.sh` (`gh` publishes `gh_<v>_checksums.txt`; `gh-stack` publishes none, so hash the
downloaded binary). Prepare and verify a new base snapshot from the updated public commit before synchronizing its configuration.
