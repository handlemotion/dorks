# Provider session forks

Versions below are those installed by the [Boat snapshot](../infra/snapshot/boat-install.sh). Local installations and older snapshots can use different versions.

## Claude Code 2.1.330

Add `--fork-session` to `claude --resume <source-id>` to copy the saved conversation into a new session. The source stays available under its original ID. Claude saves the source as JSONL under `~/.claude/projects/`. `--resume` accepts either a session ID or an absolute transcript path. In streaming JSON mode, the pinned CLI accepts `--session-id <fork-uuid>` with both flags and emits the fork ID in `system/init`. [Claude Code CLI reference](https://code.claude.com/docs/en/cli-reference), [Claude Code session storage](https://code.claude.com/docs/en/how-claude-code-works#resume-or-fork-sessions).

## Codex 0.166.0

Call `thread/fork` with the stored `threadId` and use the returned `thread.id` for the fork. The pinned schema allows `cwd`, `model`, `sandbox`, `config`, and `excludeTurns` overrides. Optional `lastTurnId` caps the copy at a completed turn, inclusive. `ephemeral: true` keeps the fork in memory. The default creates a persisted thread. [App-server thread lifecycle](https://learn.chatgpt.com/docs/app-server), [0.166.0 request schema](https://github.com/openai/codex/blob/rust-v0.166.0/codex-rs/app-server-protocol/schema/typescript/v2/ThreadForkParams.ts).

Codex merges `mcp_servers` by key across config layers, so an empty override leaves inherited servers active. `config/read` with the thread's `cwd` returns the effective configured names. A thread config override with `enabled: false` for each server disables its tools. [0.166.0 config merge](https://github.com/openai/codex/blob/rust-v0.166.0/codex-rs/config/src/merge.rs#L85), [0.166.0 config read schema](https://github.com/openai/codex/blob/rust-v0.166.0/codex-rs/app-server-protocol/schema/typescript/v2/ConfigReadParams.ts).

## OpenCode 1.19.5

Send `POST /session/{sessionID}/fork` to `opencode serve` with `{}` for the full conversation or `{ "messageID": "…" }` to stop before that message. The response is the new session, and its `id` is the handle for later requests. In 1.19.5, an unknown boundary ID causes the whole history to be copied. The fork uses the current server request's directory and keeps the source session's workspace ID. [1.19.5 HTTP handler](https://github.com/anomalyco/opencode/blob/v1.19.5/packages/opencode/src/server/routes/instance/httpapi/handlers/session.ts#L206), [1.19.5 fork implementation](https://github.com/anomalyco/opencode/blob/v1.19.5/packages/opencode/src/session/session.ts#L691).

## Antigravity CLI

The snapshot installs Google's current `agy` release at build time. An interactive session supports `/fork` to copy the conversation into a new ID in the current project, or `/fork <project_id>` to attach it to a configured project. Dorks uses `agy`'s headless stream JSON mode for turns. CLI-handled slash commands are unavailable in that stream. On `agy` 1.5.18, `agy --print /fork` exits with an explicit unsupported-in-print-mode error. `agy acp` 1.5.18 advertises resume, close, load and list, and a `session/fork` request returns JSON-RPC `-32601` (`Method not found`). [Google's interactive fork guide](https://antigravity.google/docs/cli/conversations#branching-with-fork), [Google's headless mode reference](https://antigravity.google/docs/cli/headless), [Google's ACP guide](https://antigravity.google/docs/cli/acp).
