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
 * there under the same profile, else the dork's own chat. Undefined (the default page) when the dork was deleted, archived or belongs to
 * another org.
 */
export function restoreSearch(last: LastOpen, chats: readonly Listed[]): { dork: string } | undefined {
  const dork = last.dork ? chats.find((c) => c.id === last.dork && isDork(c)) : undefined
  if (last.dork && !dork) return undefined
  const chat = last.chat ? chats.find((c) => c.id === last.chat) : undefined
  if (chat && (dork ? chat.id === dork.id || chat.parentId === dork.id : !isDork(chat) && !chat.parentId)) return { dork: chat.id }
  return dork ? { dork: dork.id } : undefined
}
