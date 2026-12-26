// Status-only PR updates held while a session is idle (ready to merge, body-less approvals, merges, closes) so the agent stays aware
// without waking to acknowledge them. Drained atomically inside lifecycle.ts dispatch when the next user_message or notify lands, and
// attached on `frame.held` (invisible in the transcript, read by the agent). `delivered_at` keeps each cid as an idempotency key so
// standing reads (standingReady) and duplicate webhooks never queue the same update twice.
import { NOTIFY_TAG } from "@dorks/shared";
import type { RuntimeEnv } from "./env";

/** At most this many held PR updates ride along with one wake. */
const MAX_HELD_EVENTS = 20;

export type HeldEvent = { cid: string; text: string };

/** Records one held update for `sessionId` (idempotent on `cid`, including after delivery). */
export async function holdSessionEvent(env: RuntimeEnv, sessionId: string, cid: string, text: string, now = Date.now()): Promise<boolean> {
  const { meta } = await env.DB.prepare("insert or ignore into runtime_held_events (cid, session_id, text, created_at) values (?, ?, ?, ?)").bind(cid, sessionId, text, now).run();
  return (meta?.changes ?? 0) > 0;
}

/** Undelivered held updates for `sessionId`, oldest first. */
export async function heldSessionEvents(env: RuntimeEnv, sessionId: string): Promise<HeldEvent[]> {
  const { results } = await env.DB.prepare("select cid, text from runtime_held_events where session_id = ? and delivered_at is null order by created_at desc limit ?")
    .bind(sessionId, MAX_HELD_EVENTS)
    .all<HeldEvent>();
  return (results ?? []).reverse();
}

/** Held PR updates as one `<dorks-event>` block attached to the next wake via `frame.held`. */
export function heldEventsDigest(texts: readonly string[]): string {
  return [
    `<${NOTIFY_TAG} source="github">`,
    `## ${texts.length === 1 ? "A pull request update" : `${texts.length} pull request updates`} while you were idle (for context only; no need to acknowledge unless relevant)`,
    "",
    ...texts.map((t) => `- ${t}`),
    `</${NOTIFY_TAG}>`,
  ].join("\n");
}

/** Merges `digest` onto `frame.held` of a `user_message` or `notify` command body, preserving any existing `held` (e.g. crew reports). */
export function attachHeldToCommand(body: string, digest: string): string | null {
  let frame: Record<string, unknown>;
  try {
    const parsed = JSON.parse(body);
    if (!parsed || typeof parsed !== "object") return null;
    frame = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  if (frame.t !== "user_message" && frame.t !== "notify") return null;
  const existing = typeof frame.held === "string" && frame.held ? frame.held : null;
  return JSON.stringify({ ...frame, held: existing ? `${existing}\n\n${digest}` : digest });
}

/** Deletes all held event rows for a session being deleted (jobs.ts). */
export const deleteSessionHeldEvents = (env: RuntimeEnv, sessionId: string) => env.DB.prepare("delete from runtime_held_events where session_id = ?").bind(sessionId);
