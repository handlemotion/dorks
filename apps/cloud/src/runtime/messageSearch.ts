// Search across a workspace's chats (GET /api/search, migration 0067): what people wrote to a dork and the reply each turn ended on,
// in a full-text index (FTS5). Rows are written in the batch of the transition that sent or ended them (lifecycle.ts dispatch), so a
// message is searchable once it is accepted, and go with their session (jobs.ts deleteSession). Matches are newest first.
import type { RuntimeEnv } from "./env";

/** How much of one message is kept: enough to find it by, short of a pasted log. */
export const MAX_INDEXED_CHARS = 4000;
export const SEARCH_LIMIT_DEFAULT = 20;
export const SEARCH_LIMIT_MAX = 50;
/** At most this many words of a query count; each is a prefix of a word in the message. */
const MAX_TERMS = 8;
/** Snippet markers: control characters no message text keeps (snippet() wraps each match in them). */
const OPEN = "\u0002";
const CLOSE = "\u0003";

export type MessageHit = {
  dorkId: string;
  role: "user" | "agent";
  /** Up to 16 words around the match, with "…" where it was cut. */
  text: string;
  /** The matched spans of `text`, as [start, end) offsets. */
  highlights: [number, number][];
  at: number;
};

/**
 * A query in FTS5's syntax from what a person typed: its words (letters and digits), each quoted and matched as a prefix, all
 * required. Operators, quotes and column filters are never passed through. null when nothing is left to search for, or when the
 * only word is one character (every message has one: that is a scan, not a search).
 */
export function ftsQuery(input: string): string | null {
  const words =
    input
      .normalize("NFKC")
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu)
      ?.slice(0, MAX_TERMS) ?? [];
  if (!words.length || (words.length === 1 && words[0]!.length < 2)) return null;
  return words.map((w) => `"${w}"*`).join(" ");
}

/** The statement that indexes one message, guarded like the rest of its transition's batch (`guard`: SQL that holds only if it landed). */
export function indexMessage(db: D1Database, m: { orgId: string; sessionId: string; role: "user" | "agent"; text: string; at: number }, guard?: { sql: string; binds: unknown[] }) {
  const text = m.text.trim().slice(0, MAX_INDEXED_CHARS);
  return db
    .prepare(`insert into runtime_messages (org_id, session_id, role, text, created_at) select ?, ?, ?, ?, ? where ${guard ? guard.sql : "1"} and ? <> ''`)
    .bind(m.orgId, m.sessionId, m.role, text, m.at, ...(guard?.binds ?? []), text);
}

export const deleteSessionMessages = (env: RuntimeEnv, sessionId: string) => env.DB.prepare("delete from runtime_messages where session_id = ?").bind(sessionId);

/** The text a user_message command carries (lifecycle.ts messageCommand), or null for any other command. */
export function userMessageText(body: string): string | null {
  try {
    const frame = JSON.parse(body) as { t?: unknown; text?: unknown; forwarded?: { text?: unknown } };
    // A forwarded message is found by the owner's words, not the envelope the worker's agent reads them in (crew.ts dork_forward).
    if (frame.t === "user_message" && typeof frame.forwarded?.text === "string") return frame.forwarded.text;
    return frame.t === "user_message" && typeof frame.text === "string" ? frame.text : null;
  } catch {
    return null;
  }
}

/** Splits snippet()'s marked text into the text and its highlighted spans. */
export function unmark(marked: string): { text: string; highlights: [number, number][] } {
  let text = "";
  const highlights: [number, number][] = [];
  let start = -1;
  for (const ch of marked) {
    if (ch === OPEN) start = text.length;
    else if (ch === CLOSE) {
      if (start >= 0 && text.length > start) highlights.push([start, text.length]);
      start = -1;
    } else text += ch;
  }
  return { text, highlights };
}

/** The org's messages that match `q`, newest first, in its live chats only (not archived, not being deleted). */
export async function searchMessages(env: RuntimeEnv, orgId: string, q: string, limit = SEARCH_LIMIT_DEFAULT): Promise<MessageHit[]> {
  const query = ftsQuery(q);
  if (!query) return [];
  const n = Math.max(1, Math.min(SEARCH_LIMIT_MAX, Math.floor(limit) || SEARCH_LIMIT_DEFAULT));
  const { results } = await env.DB.prepare(
    `select m.session_id, m.role, m.created_at, snippet(runtime_messages_fts, 0, char(2), char(3), '…', 16) as marked
       from runtime_messages_fts f
       join runtime_messages m on m.id = f.rowid
       join runtime_sessions s on s.id = m.session_id
      where runtime_messages_fts match ? and m.org_id = ? and s.archived = 0 and s.deleting = 0
      order by m.created_at desc, m.id desc
      limit ?`,
  )
    .bind(query, orgId, n)
    .all<{ session_id: string; role: string; created_at: number; marked: string }>();
  return results.map((r) => ({ dorkId: r.session_id, role: r.role === "agent" ? "agent" : "user", ...unmark(r.marked), at: r.created_at }));
}
