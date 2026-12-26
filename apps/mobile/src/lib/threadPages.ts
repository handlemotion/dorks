import type { ClientEvent } from "@dorks/shared";
import type { ThreadPage } from "./threadProtocol";
import { dropLaunchCache, onLaunchCacheClear, readLaunchCache, writeLaunchCache } from "./launchCache";
import { clearPendingMessages } from "./pendingMessages";

/**
 * Each chat's newest page as the thread last read it, kept in memory (for instant chat switching with zero disk I/O) and in the
 * account's launch cache (so signing out clears it and cold launches draw at once): a chat opens on it while the thread reads the
 * page again, as Messages does. Oversized pages are trimmed to the newest events that fit within MAX_BYTES rather than dropped, so
 * active tool-heavy chats still open immediately.
 */
const MAX_CHATS = 50;
const MAX_BYTES = 400_000;
const INDEX = "threads";
const nameOf = (session: string) => `thread-${session}`;
const keyOf = (userId: string, session: string) => `${userId}:${session}`;

const memory = new Map<string, ThreadPage>();
onLaunchCacheClear(() => memory.clear());

export const hasTranscriptContent = (page?: Partial<ThreadPage> & { hasMore?: boolean }) => Boolean(page?.hasMore || page?.events?.some((e) => e.type !== "status"));

export function readThreadPage(userId: string, session: string): ThreadPage | undefined {
  const key = keyOf(userId, session);
  const cached = memory.get(key);
  if (cached) return cached;
  const page = readLaunchCache(userId, nameOf(session)) as Partial<ThreadPage> | undefined;
  if (!Array.isArray(page?.events) || !page.events.length) return undefined;
  const out = { events: page.events };
  memory.set(key, out);
  return out;
}

/** Keeps the newest events that fit within `MAX_BYTES` (events from the server are descending: newest first). */
function fitEvents(events: ClientEvent[]): ClientEvent[] {
  const kept: ClientEvent[] = [];
  let bytes = 16;
  for (const ev of events) {
    const size = JSON.stringify(ev).length + 1;
    if (bytes + size > MAX_BYTES) break;
    kept.push(ev);
    bytes += size;
  }
  return kept;
}

/** The body of the thread's first-page read (`GET /dorks/:id/events?limit=…`), as the server sent it. */
export function writeThreadPage(userId: string, session: string, body: string) {
  let page: Partial<ThreadPage> & { hasMore?: boolean };
  try {
    page = JSON.parse(body);
  } catch {
    return;
  }
  if (!Array.isArray(page?.events)) return;
  if (hasTranscriptContent(page)) clearPendingMessages(userId, session);
  const events = body.length > MAX_BYTES ? fitEvents(page.events) : page.events;
  if (!events.length) return dropThreadPage(userId, session);
  const stored: ThreadPage = { events };
  memory.set(keyOf(userId, session), stored);
  writeLaunchCache(userId, nameOf(session), stored);
  const index = readLaunchCache(userId, INDEX);
  const recent = [session, ...(Array.isArray(index) ? index.filter((id): id is string => typeof id === "string" && id !== session) : [])];
  for (const old of recent.splice(MAX_CHATS)) {
    memory.delete(keyOf(userId, old));
    dropLaunchCache(userId, nameOf(old));
  }
  writeLaunchCache(userId, INDEX, recent);
}

function dropThreadPage(userId: string, session: string) {
  memory.delete(keyOf(userId, session));
  dropLaunchCache(userId, nameOf(session));
}
