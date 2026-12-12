import { z } from "zod";

// A turn that died (docs/turn-recovery.md): the agent's process was killed or exited in the middle of a turn, the box restarted under
// it, or it stopped answering. The bridge restarts the agent and carries the turn on a bounded number of times; past that the worker
// goes to `error` with the reason in plain words. The reason is recorded where it can be read later without a debug ID: the chat's
// transcript, the session's error, and the report its coordinator gets.

/**
 * Why a turn died. `out_of_memory`: the kernel's OOM killer ran while the turn did. `machine_restarted`: the box came back with a new
 * boot ID. `agent_killed` / `agent_exited`: the agent's process ended on a signal or with an exit code. `bridge_restarted`: the bridge
 * itself was replaced under the turn, on the same boot. `stalled`: the agent wrote nothing for too long. `machine_lost`: the Worker
 * heard nothing from the box and could not bring it back.
 */
export const turnDeathCause = z.enum(["out_of_memory", "machine_restarted", "agent_killed", "agent_exited", "bridge_restarted", "stalled", "machine_lost"]);
export type TurnDeathCause = z.infer<typeof turnDeathCause>;

export const turnDeath = z.object({
  cause: turnDeathCause,
  /** The signal that ended the agent (`SIGKILL`), or its exit code. */
  signal: z.string().max(20).optional(),
  code: z.number().int().optional(),
  /** OOM kills the kernel counted while the turn ran (/proc/vmstat `oom_kill`). */
  oomKills: z.number().int().min(0).optional(),
  /** The command that was running, clipped; `kind` when it is a known heavy step (a typecheck, a test run). */
  step: z.string().max(200).optional(),
  kind: z.enum(["install", "typecheck", "test", "build", "browser"]).optional(),
  /** How many times the turn had already been restarted when it died. */
  attempts: z.number().int().min(0).max(20),
});
export type TurnDeath = z.infer<typeof turnDeath>;

const DURING: Record<NonNullable<TurnDeath["kind"]>, string> = { install: "an install", typecheck: "a typecheck", test: "a test run", build: "a build", browser: "a headless browser run" };

/** The reason in plain words, as the end of a sentence: "ran out of memory during a typecheck", "the machine restarted". */
export function turnDeathReason(d: Pick<TurnDeath, "cause" | "signal" | "code" | "step" | "kind">): string {
  const during = d.kind ? ` during ${DURING[d.kind]}` : d.step ? ` while running \`${d.step.replace(/\s+/g, " ").slice(0, 80)}\`` : "";
  switch (d.cause) {
    case "out_of_memory":
      return `ran out of memory${during}`;
    case "machine_restarted":
      return `the machine restarted${during}`;
    case "agent_killed":
      return `the agent was killed${d.signal ? ` (${d.signal})` : ""}${during}`;
    case "agent_exited":
      return `the agent exited${d.code !== undefined ? ` with code ${d.code}` : ""}${during}`;
    case "bridge_restarted":
      return `the worker's process was restarted${during}`;
    case "stalled":
      return `the agent stopped responding${during}`;
    case "machine_lost":
      return "the machine stopped responding";
  }
}

const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const times = (n: number) => (n === 1 ? "once" : n === 2 ? "twice" : `${n} times`);

/** The session's error when recovery failed: what the chat's status line, the sidebar and the coordinator's report say. */
export function turnDiedMessage(d: TurnDeath): string {
  const reason = turnDeathReason(d);
  // "Ran out of memory…" reads as the worker's own; the others name their subject.
  const head = d.cause === "out_of_memory" ? `The turn died: it ${reason}.` : `The turn died: ${reason}.`;
  return d.attempts > 0 ? `${head} It was restarted ${times(d.attempts)} and died again.` : head;
}

/** The chat's line when a dead turn was restarted and carries on. */
export function turnRecoveredMessage(d: TurnDeath, attempt: number, max: number, grewToGB?: number): string {
  const reason = d.cause === "out_of_memory" ? `The worker ${turnDeathReason(d)}` : sentence(turnDeathReason(d));
  const how = grewToGB ? `Moved to a machine with ${grewToGB} GB and carried on` : "Restarted the agent and carried on";
  return `${reason} in the middle of the turn. ${how} (restart ${attempt} of ${max}).`;
}
