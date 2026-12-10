// Cards in a cloud session's chat (docs/org-runtime.md, phase 10). In a cloud org only the bridge writes the transcript, so an event
// the Worker wants in it (a build draft, the owner's decision on it, a build run's progress) goes to the session's command stream as
// a `{t: "note", events}` command; the bridge appends the events as a "note" record (the same records as its secure-input cards),
// then acks. The command id is derived from `key`: sending the same card twice (a retry, a run reported twice in the same state) is
// one command, which the bridge dedupes. A sleeping session's bridge writes it when it next connects.
import { realtimeFromEnv } from "../realtime/index.ts";
import type { RuntimeEnv } from "./env";
import { brainOf } from "./brainRef";
import { getSession } from "./lifecycle";

const hex = async (s: string) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, "0")).join("");

/** Appends client event bodies to a session's transcript, through its bridge. Best effort: a lost card is not worth failing the caller. */
export async function sessionCard(env: RuntimeEnv, sessionId: string, events: object[], key: string) {
  try {
    const rt = realtimeFromEnv(env);
    const s = await getSession(env, sessionId);
    if (!rt || !s || s.deleting) return false;
    const cid = `note-${(await hex(`${sessionId}|${key}`)).slice(0, 40)}`;
    await rt.sendCommand(s.org_id, s.id, { cid, body: JSON.stringify({ t: "note", events }), by: "worker" });
    // A pi dork has no bridge listening: its brain reads commands when poked (brain.ts note).
    if (s.provider === "pi") await brainOf(env, s.id).poke(s.id);
    return true;
  } catch (e) {
    console.error("cards: could not send a card", e instanceof Error ? e.message : e);
    return false;
  }
}
