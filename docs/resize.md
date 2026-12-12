# Grow on demand

A worker's Boat box starts on its build's size. When it runs short of memory, or is about to run a command that needs more, Dorks moves it to a bigger size and carries the turn on. The next time the worker sleeps and wakes, the box is back on the build's size.

Changing size on Boat means stopping the sandbox and resuming it on another machine type. The disk survives. Processes, `/tmp` and the agent's running command do not. Most of this feature is about making that stop invisible to the person in the chat.

## Policy

The policy comes from the build (`growPolicy` in `packages/core/src/resize.ts`):

- The build's size is the smallest size its workers run on.
- The largest size is one size up unless the build's Largest Size says otherwise. Sizes the team's Boat plan does not include are skipped, using `GET /limits`. On the $20 plan that is `xlarge`.
- Grow on Demand is on by default. Turn it off under Machine in the build's settings.
- A box resizes at most `RESIZES_PER_DAY` (8) times in 24 hours and never twice within two minutes. Ten of the plan's daily starts are always left for ordinary wakes.

The decisions (may this box grow, to which size, is the budget spent) are made by [theseus](https://github.com/handlemotion/theseus), vendored in `packages/core/src/theseus`. It is vendored because `@dorks/core` is published to npm from a public repository and theseus is private and unpublished, so neither a git dependency nor a registry dependency would install for people outside the team. `packages/core/src/theseus/README.md` says how to update the copy.

## What asks for a resize

The bridge asks, over the `resize` rpc it already has to the Worker (`infra/bridge/src/resize`):

- Before a heavy command: the Claude Code `PreToolUse` hook looks at each Bash command. Installs, typechecks, test suites, builds and headless browsers (`heavyStep` in `packages/core/src/resize.ts`) ask for a box with at least 8 GB and hold the command until the machine has moved. The agent then runs the command on the new machine.
- When memory runs low: a watcher samples `/proc` and the memory limit of Boat's `user.slice` cgroup every two seconds and asks to grow when the box is close to the limit. On real Boat this fires about 15 seconds before the kernel would start killing processes.

Codex and Antigravity have no command hook, so they rely on the watcher.

## What happens during a resize

```text
bridge  -> Worker   rpc resize {reason, minMemoryGB?}
Worker              checks the policy, marks the session "resizing", queues a resize job
Worker  -> bridge   checkpoint
bridge              writes <state dir>/resize.json (session id, the turn's last text), answers "checkpointed"
Worker  -> Boat     stop, wait for archived, resume {type}, wait for ready
Worker  -> box      starts the bridge
bridge              finds resize.json, resumes the agent session, sends it a note to carry on
bridge  -> Worker   ready
Worker              clears the mark, delivers what was queued
```

The session keeps its state (`working` or `idle`) the whole time. `resizing` is a mark next to it (`runtime_sessions.resizing`), so nothing that watches for a crash or a stalled turn fires. The chat shows one status line, "Growing this machine to 8 GB…".

Messages sent during the resize go to the session's command stream as usual and reach the agent after it has carried on. A message sent while the session is idle does not cancel the resize.

If Boat refuses the new size at resume (for example `machine_class_plan_required`), the box comes back on its old size. When Boat hands back the same machine, the bridge is told to drop the checkpoint and nothing restarts.

A checkpoint older than 30 minutes is ignored, so a file left behind by a failed resize cannot speak into a later turn.

## Back to the build's size

A box is never shrunk in the middle of work. When a sleeping worker wakes (`shrinkOnWake` in `apps/cloud/src/runtime/resize.ts`), a sandbox that is stopped on a bigger size is resumed on the build's size. That is the same start a plain wake uses, so shrinking costs no extra start.

## Usage

`runtime_machine_spans` records the time a box spent on each size. `GET /dorks/:id/machine` returns the current size, the largest size, seconds and Boat cost per size, and the last resizes. The composer footer shows the current size next to the build's name, and Details has a Machine section.

## Measured on Boat

From `apps/cloud/scripts/resize-e2e.mjs`, which runs the Worker locally against real Boat, s2 and Claude (four runs, December 2026, $20 plan):

| Step | Time |
| --- | --- |
| Checkpoint written after the request | 0.7 to 1.2 s |
| Request to the box ready on 8 GB | 8.8 to 18.1 s |
| Bridge start to ready on the new machine | 1.6 to 2.1 s |
| Sleep (stop) | 4.4 to 11 s |
| Wake on the build's size | 3.3 to 4.8 s |

Kept across a resize: `/home/user`, `/data`, enabled services, the hosted URL. Lost: `/tmp`, `~/.cache`, every process, the hostname and IP.

Not yet seen against real Boat: `rate_limited` with Retry-After, `type_too_small`, a stop Boat cannot finish, and a box whose own bridge (from the base snapshot) restores the turn. The end-to-end script runs the bridge on the test machine.
