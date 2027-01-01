// Cards in a cloud session's chat (docs/org-runtime.md, phase 10). While a bridge is running it owns the transcript, so an event
// the Worker wants in it (a build draft, the owner's decision on it, a build run's progress, a ship card) goes to the session's
// command stream as a `{t: "note", events}` command; the bridge appends the events as a "note" record, then acks. When the session
// is asleep or failed (no bridge is running, e.g. a PR merged hours after the box paused), the Worker appends the "note" record
// straight to the `events` stream so the card appears immediately without waking the box. The id derived from `key` dedupes both.
import { realtimeFromEnv } from "../realtime/index.ts";
import type { RuntimeEnv } from "./env";
import { brainOf } from "./brainRef";
import { getSession } from "./lifecycle";

const hex = async (s: string) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, "0")).join("");

/** No bridge is running for this session (pi uses its in-Worker brain instead of a sandbox bridge). */
export const sessionHasNoBridge = (s: { state: string; provider?: string | null }) => s.provider !== "pi" && (s.state === "sleeping" || s.state === "error");

/** Appends client event bodies to a session's transcript: through its bridge while awake, or straight to `events` while asleep. */
export async function sessionCard(env: RuntimeEnv, sessionId: string, events: object[], key: string) {
  try {
    const rt = realtimeFromEnv(env);
    const s = await getSession(env, sessionId);
    if (!rt || !s || s.deleting) return false;
    const cid = `note-${(await hex(`${sessionId}|${key}`)).slice(0, 40)}`;
    if (sessionHasNoBridge(s)) {
      const wrote = await rt.appendNote(
        s.org_id,
        s.id,
        { cid, events },
        {
          canWrite: async () => {
            const cur = await getSession(env, sessionId);
            return !!cur && !cur.deleting && sessionHasNoBridge(cur);
          },
        },
      );
      if (wrote) return true;
      const cur = await getSession(env, sessionId);
      if (!cur || cur.deleting) return false;
    }
    await rt.sendCommand(s.org_id, s.id, { cid, body: JSON.stringify({ t: "note", events }), by: "worker" });
    // A pi dork has no bridge listening: its brain reads commands when poked (brain.ts note).
    if (s.provider === "pi") await brainOf(env, s.id).poke(s.id);
    return true;
  } catch (e) {
    console.error("cards: could not send a card", e instanceof Error ? e.message : e);
    return false;
  }
}
