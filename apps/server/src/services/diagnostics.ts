import type { App } from "../app";

// The private diagnostics log (docs/debugging.md): what happened to a dork that its transcript does not say. Machine inputs and the
// states they led to, failed box operations, the bridge socket dialing, closing and going silent. It is read by the dork's own agent
// and by an agent holding a debug ID for it (services/debugging.ts); it never leaves this server (no Sentry, no cloud).
//
// Writing never fails the caller: a diagnostics write that throws (the database closing) is dropped.

/** Each dork keeps this many entries, the newest. */
export const DIAG_KEEP = 400;
const MAX_DETAIL_CHARS = 2_000;

export type DiagKind =
  /** A lifecycle machine input, the state before and after, and the effects it ran. */
  | "machine"
  /** A box operation failed (the message is the one the chat shows). */
  | "op_failed"
  /** The provider says the box is gone. */
  | "box_gone"
  /** No heartbeat from the bridge for BRIDGE_STALE_MS. */
  | "bridge_lost"
  /** The server's link to the bridge: dialing failed, the socket opened, authenticated, closed, or went silent. */
  | "bridge_link"
  /** A bridge rpc the server refused or that failed. */
  | "rpc_error"
  /** Another dork's agent read this one's debug data with a debug ID (services/debugging.ts): who, and what. */
  | "debug_read";

export interface DiagEntry {
  ts: number;
  kind: DiagKind;
  detail: Record<string, unknown>;
  /** The same entry repeated this many times in a row; `ts` is the last one. */
  count: number;
}

/** URLs lose their query and fragment (a Boat port token rides in `?_token=`); long text is cut. */
export function safeText(text: string, max = 300): string {
  const out = text.replace(/\b(https?|wss?):\/\/[^\s"'<>?#]+[?#][^\s"'<>]*/g, (u) => u.split(/[?#]/)[0] + "?…");
  return out.length > max ? out.slice(0, max) + "…" : out;
}

export function diag(app: App, dorkId: string, kind: DiagKind, detail: Record<string, unknown> = {}) {
  try {
    let text = JSON.stringify(detail);
    if (text.length > MAX_DETAIL_CHARS) text = JSON.stringify({ truncated: text.slice(0, MAX_DETAIL_CHARS) });
    const last = app.db.get<{ id: number; kind: string; detail: string }>("SELECT id, kind, detail FROM dork_diag WHERE dork_id = ? ORDER BY id DESC LIMIT 1", dorkId);
    if (last && last.kind === kind && last.detail === text) {
      app.db.run("UPDATE dork_diag SET count = count + 1, ts = ? WHERE id = ?", app.now(), last.id);
      return;
    }
    app.db.run("INSERT INTO dork_diag (dork_id, ts, kind, detail) VALUES (?, ?, ?, ?)", dorkId, app.now(), kind, text);
    app.db.run("DELETE FROM dork_diag WHERE dork_id = ? AND id <= (SELECT id FROM dork_diag WHERE dork_id = ? ORDER BY id DESC LIMIT 1 OFFSET ?)", dorkId, dorkId, DIAG_KEEP);
  } catch {
    /* the database is closing, or the dork was just deleted: diagnostics are best effort */
  }
}

/** The newest `limit` entries, oldest first. */
export function diagTail(app: App, dorkId: string, limit = 100): DiagEntry[] {
  return app.db
    .all<{ ts: number; kind: DiagKind; detail: string; count: number }>("SELECT ts, kind, detail, count FROM dork_diag WHERE dork_id = ? ORDER BY id DESC LIMIT ?", dorkId, limit)
    .reverse()
    .map((r) => ({ ts: r.ts, kind: r.kind, detail: JSON.parse(r.detail) as Record<string, unknown>, count: r.count }));
}
