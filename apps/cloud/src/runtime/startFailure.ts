// A worker whose box never came up (a Mac that Namespace refused, a sandbox Boat could not make): what its row says about it, and who
// is told. The lifecycle paused a failed worker's box and then called it sleeping (it stays in error now: core machine.ts; older rows
// still read sleeping), so the reason was kept in last_error and shown nowhere: the chat read "sleeping", or the step it was on, and a
// coordinator waited on a first turn that could not start (handlemotion/dorks docs/mac-workers.md, "When a Mac does not start").
import { MAC_STAGE_LABELS, isMacStage } from "@dorks/shared";
import type { RuntimeEnv } from "./env";

type FailedRow = { state: string; provider?: string | null; last_error?: string | null; bridge_connected_at?: number | null };

/**
 * Why the session's box did not start, while that is still how things stand: its last operation failed and no bridge has connected
 * from the box it was for (attachBox clears bridge_connected_at for every new box; the bridge's first contact sets it). Null once the
 * worker is on its way up again (creating, waking), once a bridge has connected, and for a pi dork (it has no bridge).
 */
export const startFailure = (r: FailedRow): string | null => (r.last_error && !r.bridge_connected_at && r.provider !== "pi" && (r.state === "error" || r.state === "sleeping") ? r.last_error : null);

/** The state the app and a coordinator see: a worker that failed to start is in error until it is tried again, not asleep. */
export const shownState = (r: FailedRow): string => (startFailure(r) ? "error" : r.state);

/** What the watchdog says of a Mac that did not come up in time: the step it stopped on, and that a message tries again. */
export function macTimeout(stage: string | null | undefined, hasBox: boolean): string {
  if (stage === "starting" || (hasBox && !stage)) return "The Mac was set up, but its agent did not connect to Dorks in time. Send a message to try again on a new Mac.";
  const at = isMacStage(stage) ? ` (it stopped at "${MAC_STAGE_LABELS[stage]}")` : "";
  return `The Mac did not come up in time${at}. Send a message to try again on a new Mac.`;
}

/** Tells the worker's coordinator, if it has one, that it could not start (crew.ts). Best effort: never the caller's failure. */
export async function startFailed(env: RuntimeEnv, sessionId: string, why: string, key: string) {
  try {
    await (await import("./crew")).reportStartFailure(env, sessionId, why, key);
  } catch (e) {
    console.error("crew: start failure not reported", e instanceof Error ? e.message.slice(0, 200) : e);
  }
}
