import { dropLaunchCache, onLaunchCacheClear, readLaunchCache, writeLaunchCache } from "./launchCache";

/**
 * Initial messages of newly created chats whose cloud sandbox has not echoed them into the transcript stream yet.
 * Kept in memory and in the launch cache (cleared once the first page returns a real user_message) so the WebView thread
 * renders the user's message at the top right away instead of starting empty while the agent boots.
 */
const memory = new Map<string, string[]>();
onLaunchCacheClear(() => memory.clear());
const cacheName = (session: string) => `pending-${session}`;
const keyOf = (userId: string, session: string) => `${userId}:${session}`;

export function recordPendingMessage(userId: string, session: string, text: string) {
  const trimmed = text.trim();
  if (!trimmed) return;
  const existing = readPendingMessages(userId, session) ?? [];
  if (existing.some((m) => m.trim() === trimmed)) return;
  const next = [...existing, text];
  memory.set(keyOf(userId, session), next);
  writeLaunchCache(userId, cacheName(session), next);
}

export function readPendingMessages(userId: string, session: string): string[] | undefined {
  const key = keyOf(userId, session);
  const cached = memory.get(key);
  if (cached) return cached.length ? cached : undefined;
  const raw = readLaunchCache(userId, cacheName(session));
  const list = Array.isArray(raw) ? raw.filter((v): v is string => typeof v === "string" && !!v.trim()) : [];
  if (list.length) memory.set(key, list);
  return list.length ? list : undefined;
}

export function clearPendingMessages(userId: string, session: string) {
  memory.delete(keyOf(userId, session));
  dropLaunchCache(userId, cacheName(session));
}
