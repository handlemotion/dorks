# Turns that die

A turn can stop without ending: the kernel's OOM killer takes the agent, the agent crashes, the box restarts, the bridge is replaced, or the agent hangs. Before this, such a turn left the worker reading "sleeping" with no error and no report to its coordinator. Now the bridge restarts the turn, and when that fails the worker stops in `error` with the reason.

Code: `infra/bridge/src/turn-recovery.ts` and the "a turn that died" section of `infra/bridge/src/bridge.ts`, `packages/shared/src/turnDeath.ts` (causes and wording), dorks-cloud `src/runtime/bridge.ts` (`exitReason`), `lifecycle.ts` and `crew.ts` (`reportDeath`), `timers.ts` (`failLostTurns`), `packages/core/src/machine.ts` (`paused`).

## What used to happen

| Step | Effect |
|---|---|
| The bridge restarted under a turn and its new agent was idle | It said `ready` and `turn_idle`: the Worker ended the turn as a normal one and the box slept five minutes later |
| A failure moved the session to `error` and paused the box | The pause's `paused` input turned `error` into `sleeping`, and the error text is only shown in `error` |
| No `turn_complete` was written | The crew report reads finished turns, so the coordinator heard nothing, or "(no final message)" |
| The chat's group had no turn end | "Worked for" counted to the next message, hours later |

## Detection

While a turn runs the bridge keeps `turn.json` in its state directory, fsynced: when it started, the boot ID, the kernel's `oom_kill` count (`/proc/vmstat`), the agent's session, the user's message and the last shell command. It is removed when the turn ends or the box is paused on purpose.

| Found by | How | Cause recorded |
|---|---|---|
| The bridge, alive | The agent's process ended under an open turn | `out_of_memory` when it was killed and the OOM count rose, else `agent_killed` (with the signal) or `agent_exited` (with the code) |
| The bridge, alive | Nothing from the agent for 30 minutes, 3 hours while a tool runs | `stalled` |
| A bridge that starts | `turn.json` is there and the Worker's configure says `working` | `machine_restarted` (new boot ID), `out_of_memory` (same boot, OOM count rose) or `bridge_restarted` |
| The Worker's tick | A `working` session whose bridge stayed silent for 15 minutes through a restart of the bridge | `machine_lost` |

`working` in configure is `state = working` with no message on its way. After a Stop, a pause or a finished turn the state has moved on, and a leftover file is dropped.

## Recovery

A dead turn is restarted at most twice (`MAX_RECOVERIES`). The bridge starts the agent on its saved session and sends a note that says what happened and which command was cut off; without a session on disk the note repeats the user's message. The chat shows one line, for example "The worker ran out of memory during a typecheck in the middle of the turn. Restarted the agent and carried on (restart 1 of 2)." The session stays `working` throughout.

When memory killed the turn and the box may grow ([Grow on Demand](resize.md)), the bridge asks for a bigger machine first (`reason: oom_kill`). The Worker's checkpoint finds the turn although no agent runs, and the bridge on the bigger machine carries it on, saying so. If the grow is refused or the machine has not moved after 90 seconds, the turn is restarted in place and told to run the command by itself.

## When recovery fails

The bridge sends `agent_exited` with the death. The Worker sets the session's error to its plain words ("The turn died: it ran out of memory during a typecheck. It was restarted twice and died again.") and moves it to `error`, where it stays after its box pauses. The chat's status line and the Sessions list show the reason, the turn's time stops at the death, and the next message wakes the worker.

A worker with a coordinator reports the failure at once (`reportDeath`): the coordinator is woken with the reason, and `dork_list` shows `error` with it. A machine that never started is reported by `reportStartFailure` instead ([mac-workers.md](mac-workers.md)), never by both.

## Where the exit reason is kept

- The chat's transcript: the restart lines and the final error.
- The session's `last_error`, read by the app and by `dork_list` and `dork_get`.
- `turn-deaths.jsonl` in the box's state directory: one line per death with the cause, signal, exit code, OOM kills counted, the command, the boot ID and what was done. It has no message text.
- The Worker's log: `turn restarted` and `agent exited` lines with the same record.

## Checks

`infra/bridge/test/turn-recovery.test.ts` covers the diagnosis and the bridge with a fake CLI. `apps/cloud/test/runtime/turn-death.test.ts` covers the Worker. `apps/cloud/scripts/turn-death-e2e.mjs` runs it with the real Worker, s2, bridge and Claude: a kill mid-turn, an OOM kill under a memory cgroup, a bridge killed with its agent, and a turn that cannot be restarted.

In the mock app (`pnpm dev:mock`), a message holding `[mock: died]` ends its turn the same way: one restart line, then the error with its reason.
