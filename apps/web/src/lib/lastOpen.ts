import { isDork, type ScreenOf } from './screenKind'

/**
 * Where the dorks page was last: the profile picked in the sidebar's profiles bar (a dork's id; none: the personal one) and the chat
 * open in it. Kept per account and org in localStorage (`useStoredValue`), so a restart or an update's relaunch opens on it again.
 */
export interface LastOpen {
  dork?: string
  chat?: string
}

/** The storage key for one account (`userId`, none when signed out) in one org (none: this computer's own server). */
export const lastOpenKey = (userId: string | null | undefined, orgId: string | null | undefined) => `dorks.last-open.${userId ?? 'local'}.${orgId ?? 'home'}`

/** What is stored, read back; anything unreadable is nothing remembered. Stable, for `useStoredValue`. */
export function parseLastOpen(raw: string | null): LastOpen {
  if (!raw) return {}
  try {
    const v: unknown = JSON.parse(raw)
    if (!v || typeof v !== 'object') return {}
    const { dork, chat } = v as Record<string, unknown>
    return { ...(typeof dork === 'string' && dork ? { dork } : {}), ...(typeof chat === 'string' && chat ? { chat } : {}) }
  } catch {
    return {}
  }
}

type Listed = { id: string } & ScreenOf

/**
 * The `dork` search that reopens what was open last, checked against this org's live (unarchived) chats: the chat when it is still
 * there, else undefined (the default New worker page).
 */
export function restoreSearch(last: LastOpen, chats: readonly Listed[]): { dork: string } | undefined {
  const id = last.chat ?? last.dork
  const chat = id ? chats.find((c) => c.id === id) : undefined
  return chat ? { dork: chat.id } : undefined
}
