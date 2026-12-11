import { useCallback } from 'react'
import { useStoredValue } from './storedOrder'
import { isDork, type ScreenOf } from './screenKind'

/**
 * What the desktop sidebar shows (docs/modes.md, "App"): one dork's work or the owner's own. The dork balls at the top of the sidebar
 * pick it: **No dork** (`'none'`) lists the workers the owner started directly, a dork's ball lists that dork's thread and the workers
 * it started. Kept per browser and per org in localStorage, like the rows' order, and shared with home (`DorksHome`), which opens
 * the scope's place: the dork's thread, or the new worker form for No dork. `undefined` until the owner picks one: the primary dork.
 */
export type SidebarScope = 'none' | (string & {})

/** The storage key for an org's scope (`home`: the personal org). */
export const scopeKey = (org: string | undefined) => `dorks.sidebar-scope.${org ?? 'home'}`

const parseScope = (raw: string | null): SidebarScope | undefined => {
  try {
    const v: unknown = raw ? JSON.parse(raw) : undefined
    return typeof v === 'string' && v ? v : undefined
  } catch {
    return undefined
  }
}

/** The scope a thread belongs to: a dork is its own, a dork's worker its dork's, a worker the owner started No dork. */
export const scopeOf = (thread: ScreenOf & { id: string }): SidebarScope => (isDork(thread) ? thread.id : (thread.parentId ?? 'none'))

/** The stored scope and its setter. */
export function useSidebarScope(storageKey: string) {
  const [scope, save] = useStoredValue(storageKey, parseScope)
  const set = useCallback((next: SidebarScope) => save(next), [save])
  return [scope, set] as const
}

/**
 * The scope the sidebar shows: the stored one while it still names a live dork (or No dork), else the primary dork, else No dork.
 * `dorks` are the live dorks' ids.
 */
export function shownScope(stored: SidebarScope | undefined, dorks: string[], primary: string | undefined): SidebarScope {
  if (stored === 'none') return 'none'
  if (stored && dorks.includes(stored)) return stored
  return primary ?? dorks[0] ?? 'none'
}
