import { errorEvent } from "@dorks/shared";
import type { App } from "../app";
import { getDork, runtimeOf, type DorkRow } from "../data";
import { foldInbox } from "../services/notify";
import { foldCrew } from "../services/crew";
import { foldComments } from "../services/comments";
import { expireLocal } from "../services/local";
import { expireInput } from "../services/inputs";
import { diag, safeText } from "../services/diagnostics";
import {
  append,
  beginPause,
  BRIDGE_STALE_MS,
  cancelTimer,
  dispatch,
  enqueueConfigure,
  finishPause,
  HEARTBEAT_MS,
  isAwake,
  patchDork,
  patchRuntime,
  queued,
  schedulePauseRetry,
  setTimer,
  sleepsWhenIdle,
} from "./dispatch";

/** A debounce window closed: everything buffered for the agent becomes one notification. */
const FOLDS: Record<string, (app: App, dorkId: string) => void> = {
  notify: foldInbox, // PR events (services/notify.ts)
  crew_notify: foldCrew, // reports and notes from the dork's crew (docs/crew.md)
  comments_notify: foldComments, // the owner's comments on a running preview (services/comments.ts)
};

/** The idle timer ran out. A local dork's, armed before local dorks stopped sleeping, does nothing. */
function sleepDue(app: App, dork: DorkRow) {
  if (sleepsWhenIdle(dork)) dispatch(app, dork.id, { t: "sleep_due" });
}

/** A user-visible timer fired (the scheduler already claimed its row). Runs in one transaction. */
export function fireTimer(app: App, dorkId: string, name: string) {
  const dork = getDork(app.db, dorkId);
  if (!dork || dork.deleting) return;
  if (expireLocal(app, dorkId, name)) return; // `local:<request id>`: an unanswered request to use the owner's computer
  if (expireInput(app, dorkId, name)) return; // `input:<request id>`: an unanswered request for secure inputs
  const fold = FOLDS[name];
  if (fold) return fold(app, dorkId);
  const rt = runtimeOf(app.db, dorkId);
  switch (name) {
    case "sleep":
      sleepDue(app, dork);
      break;
    case "watchdog":
      if (dork.state === "waking" && dork.boxId && !dork.archived) {
        console.error(`${new Date(app.now()).toISOString()} watchdog: ${dorkId} did not wake; replacing its box`);
        append(
          app,
          dorkId,
          errorEvent({
            code: "timeout",
            message: "The sandbox did not wake up, so Dork is starting a fresh one. Unpushed changes in the old sandbox are lost, and the agent starts without its earlier context.",
          }),
        );
        dispatch(app, dorkId, { t: "wake_failed" });
        break;
      }
      if (isAwake(dork.state)) append(app, dorkId, errorEvent({ code: "timeout", message: "timed out waiting for the sandbox" }));
      dispatch(app, dorkId, { t: "watchdog" });
      break;
    case "flush":
      finishPause(app, dorkId); // flush timeout (a no-op if the pause was cancelled meanwhile)
      break;
    case "pause_retry":
      // A pause failed while in `error`; the box may still be running. (A message since then started a new op, which cancels this.)
      if (dork.state === "error" && dork.boxId) beginPause(app, dorkId);
      break;
    case "bridge_watch":
      if (!isAwake(dork.state)) break;
      if (!rt.bridgeLost && app.now() - rt.bridgeSeenAt > BRIDGE_STALE_MS) {
        patchRuntime(app, dorkId, { bridgeLost: true });
        diag(app, dorkId, "bridge_lost", { silentMs: app.now() - rt.bridgeSeenAt, state: dork.state });
        dispatch(app, dorkId, { t: "bridge_lost" });
      }
      setTimer(app, dorkId, "bridge_watch", HEARTBEAT_MS);
      break;
  }
}

/**
 * An effect (box call, secret resolution) failed. The message must already be safe to show.
 * `gen` ties the failure to the box operation that produced it: a failure from a superseded operation is ignored.
 */
/** A failed op's error line; the same failure again (a capped pause retry, a resend while Boat is unreachable) is not repeated. */
function appendFailure(app: App, dorkId: string, message: string) {
  const last = app.db.get<{ body: string }>("SELECT body FROM events WHERE dork_id = ? ORDER BY seq DESC LIMIT 1", dorkId);
  const body = last ? (JSON.parse(last.body) as { type?: string; message?: string }) : null;
  if (body?.type === "error" && body.message === message) return;
  append(app, dorkId, errorEvent({ code: "failed", message }));
}

export function opFailed(app: App, dorkId: string, message: string, gen?: number) {
  const dork = getDork(app.db, dorkId);
  if (!dork || dork.deleting) return; // deleted while the effect ran: nothing left to fail
  if (gen !== undefined) {
    const rt = runtimeOf(app.db, dorkId);
    if (gen !== rt.opGen) {
      diag(app, dorkId, "op_failed", { message: safeText(message), gen, superseded: true });
      return void console.error("ignoring failure of a superseded box operation", dorkId); // consumed or replaced
    }
    // The failed op is now settled: the next one gets a fresh generation, and a failed pause is no longer pending.
    const cancelled = rt.pause?.gen === gen && rt.pause.phase === "cancelled";
    patchRuntime(app, dorkId, { opGen: gen + 1, ...(rt.pause?.gen === gen ? { pause: undefined } : {}) });
    if (cancelled) return; // a message already took the pause back: the box is still up, so the dork stays as it is
  }
  diag(app, dorkId, "op_failed", { message: safeText(message), ...(gen !== undefined ? { gen } : {}) });
  appendFailure(app, dorkId, message);
  dispatch(app, dorkId, { t: "op_failed" });
  // In `error` with a box and no pause under way (the pause that error triggers has itself failed): keep trying, capped.
  const after = getDork(app.db, dorkId);
  if (after?.state === "error" && after.boxId && !runtimeOf(app.db, dorkId).pause) schedulePauseRetry(app, dorkId);
}

/**
 * The provider says `boxId` no longer exists. Forget it (and the session that lived on its disk, which a recreated box does
 * not have) and fail the op, atomically, so the machine's `error` + !hasBox path recreates the box on the next message.
 * No-op if the dork now points at a different box: a stale resume must not clobber a newer one.
 */
export function boxGone(app: App, dorkId: string, boxId: string, message: string) {
  const dork = getDork(app.db, dorkId);
  if (!dork || dork.deleting || dork.boxId !== boxId) return;
  diag(app, dorkId, "box_gone", { boxId, message: safeText(message) });
  patchDork(app, dorkId, { boxId: undefined, claudeSessionId: undefined, codexThreadId: undefined, previews: undefined }); // hosted URLs died with the box
  appendFailure(app, dorkId, message);
  dispatch(app, dorkId, { t: "op_failed" });
}

/** The box a dork gave up on is deleted: forget it and the session and previews that lived on it. No-op if the dork moved on. */
export function boxReplaced(app: App, dorkId: string, boxId: string) {
  const dork = getDork(app.db, dorkId);
  if (!dork || dork.boxId !== boxId) return;
  patchDork(app, dorkId, { boxId: undefined, claudeSessionId: undefined, codexThreadId: undefined, previews: undefined });
}

/**
 * Records the freshly created box. Returns "orphaned" if the dork was deleted (or already purged) while `createFromSnapshot`
 * was in flight, or if a newer create attempt already recorded a different box: nothing tracks this one, so the caller must delete it.
 */
export function boxCreated(app: App, dorkId: string, boxId: string, sleepMinutes: number, gen: number): "ok" | "orphaned" {
  const dork = getDork(app.db, dorkId);
  if (!dork || dork.deleting) return "orphaned";
  if (dork.boxId && dork.boxId !== boxId) return "orphaned";
  const rt = runtimeOf(app.db, dorkId);
  if (gen !== rt.opGen) console.error("recording the box of a superseded create", dorkId);
  patchRuntime(app, dorkId, { sleepMinutes });
  patchDork(app, dorkId, { boxId });
  // The create outlived its dork's patience (watchdog -> error while there was no box to pause): the box now runs under `error`.
  if (dork.state === "error") beginPause(app, dorkId, true);
  return "ok";
}

/**
 * Box resumed. If the bridge never lost its connection (agent crashed, box stayed up) no new connect will trigger `configure`.
 * If the dork gave up on this resume meanwhile the box is running unwanted, and any pause issued before this point may have
 * finished before the resume did: pause again, ordered after it.
 */
export function boxResumed(app: App, dorkId: string, boxId?: string) {
  const dork = getDork(app.db, dorkId);
  if (!dork || dork.deleting) return;
  // The dork gave up on this box: it is being replaced (and deleted), or already was.
  if (dork.state === "creating" || (boxId !== undefined && dork.boxId !== boxId)) return;
  if (dork.state === "error" || dork.state === "sleeping") return beginPause(app, dorkId, true);
  enqueueConfigure(app, dorkId); // idempotent on the bridge side
}

/**
 * The box is paused. Ignored if a newer box operation superseded this pause. If a message took the pause back while the box
 * call was in flight (`cancelled`) or queued work remains, the box is down under a dork that wants to run, so it wakes again.
 */
export function boxPaused(app: App, dorkId: string, gen: number) {
  const dork = getDork(app.db, dorkId);
  if (!dork || dork.deleting) return;
  const rt = runtimeOf(app.db, dorkId);
  if (gen !== rt.opGen) return void console.error("ignoring pause of a superseded box operation", dorkId);
  const cancelled = rt.pause?.phase === "cancelled";
  patchRuntime(app, dorkId, { opGen: gen + 1, pause: undefined, pauseRetries: 0 });
  cancelTimer(app, dorkId, "pause_retry");
  dispatch(app, dorkId, { t: "paused" });
  // Never from `error`: its pause is the failure's cleanup, and re-waking a dork whose wake just failed would loop forever.
  const after = getDork(app.db, dorkId);
  if (dork.state !== "error" && after && !after.archived && after.state === "sleeping" && (cancelled || queued(app, dorkId))) dispatch(app, dorkId, { t: "user_message" });
}
