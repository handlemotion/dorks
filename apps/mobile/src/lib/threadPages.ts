import type { ThreadPage } from "./threadProtocol";
import { dropLaunchCache, readLaunchCache, writeLaunchCache } from "./launchCache";
import { clearPendingMessages } from "./pendingMessages";

/**
 * Each chat's newest page as the thread last read it, kept with the account's launch cache (so signing out clears it): a chat opens
 * on it while the thread reads the page again, as Messages does. Only the chats opened most recently are kept, and no page larger
 * than MAX_BYTES (a page of long tool output is not worth the disk).
 */
const MAX_CHATS = 30;
const MAX_BYTES = 400_000;
const INDEX = "threads";
const nameOf = (session: string) => `thread-${session}`;

export function readThreadPage(userId: string, session: string): ThreadPage | undefined {
  const page = readLaunchCache(userId, nameOf(session)) as Partial<ThreadPage> | undefined;
  return Array.isArray(page?.events) && page.events.length ? { events: page.events } : undefined;
}

/** The body of the thread's first-page read (`GET /dorks/:id/events?limit=…`), as the server sent it. */
export function writeThreadPage(userId: string, session: string, body: string) {
  if (body.length > MAX_BYTES) {
    clearPendingMessages(userId, session);
    return dropThreadPage(userId, session);
  }
  let page: Partial<ThreadPage>;
  try {
    page = JSON.parse(body);
  } catch {
    return;
  }
  if (!Array.isArray(page?.events)) return;
  if (page.events.some((e) => e.type === "user_message")) clearPendingMessages(userId, session);
  writeLaunchCache(userId, nameOf(session), { events: page.events });
  const index = readLaunchCache(userId, INDEX);
  const recent = [session, ...(Array.isArray(index) ? index.filter((id): id is string => typeof id === "string" && id !== session) : [])];
  for (const old of recent.splice(MAX_CHATS)) dropLaunchCache(userId, nameOf(old));
  writeLaunchCache(userId, INDEX, recent);
}

function dropThreadPage(userId: string, session: string) {
  dropLaunchCache(userId, nameOf(session));
}
