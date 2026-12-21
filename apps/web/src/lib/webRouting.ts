import { isDesktop } from '@dorks/desktop/shell'

/**
 * Clean path routing for the hosted web app (`dorks.build/<orgslug>/...`).
 *
 * Outside the desktop shell, phone WebView, and hash-routed dev/shot sessions, the router uses browser history with the
 * active organization's slug as the leading path segment (`/acme/dorks`, `/acme/settings/organization`). `/app` is the
 * slugless entry point: once the account's orgs load, the URL is replaced with `/<slug>/...`.
 */
const INTERNAL_ROOTS = new Set(['dorks', 'builds', 'automations', 'plugins', 'customize', 'settings', 'invite', 'auth', 'sessions', 'dev'])

export interface ParsedWebPath {
  orgSlug: string | null
  innerPath: string
}

/** Splits `/<orgslug>/dorks` into `{ orgSlug: 'acme', innerPath: '/dorks' }`, and `/app/...` into `{ orgSlug: null, innerPath }`. */
export function parseWebPath(pathname: string): ParsedWebPath {
  const clean = pathname.startsWith('/') ? pathname : `/${pathname}`
  const trimmed = clean.replace(/^\/+/, '')
  if (!trimmed) return { orgSlug: null, innerPath: '/' }
  const slash = trimmed.indexOf('/')
  const first = slash === -1 ? trimmed : trimmed.slice(0, slash)
  const rest = slash === -1 ? '' : trimmed.slice(slash)
  if (first === 'app') return { orgSlug: null, innerPath: rest || '/' }
  if (INTERNAL_ROOTS.has(first)) return { orgSlug: null, innerPath: clean }
  try {
    return { orgSlug: decodeURIComponent(first), innerPath: rest || '/' }
  } catch {
    return { orgSlug: first, innerPath: rest || '/' }
  }
}

/** Formats an internal router path under `orgSlug` (or `/app` before an org is known). */
export function formatWebPath(innerPath: string, orgSlug: string | null): string {
  const path = innerPath.startsWith('/') ? innerPath : `/${innerPath}`
  if (path === '/dev' || path.startsWith('/dev/')) return path
  const prefix = orgSlug ? `/${encodeURIComponent(orgSlug)}` : '/app'
  return path === '/' ? prefix : `${prefix}${path}`
}

/** True when this page should use clean browser-history URLs (`dorks.build/<orgslug>/...`) instead of hash routing. */
export function isCleanWebRouting(): boolean {
  if (typeof window === 'undefined') return false
  if (import.meta.env.MODE === 'phone' || (window as { __DORKS_PHONE__?: unknown }).__DORKS_PHONE__) return false
  if (isDesktop()) return false
  if (window.location.protocol !== 'http:' && window.location.protocol !== 'https:') return false
  if (window.location.hash.startsWith('#/')) return false
  // Local dev with a companion launch URL (`pnpm dev:web` / `pnpm dev:mock`) keeps hash routing at `/`.
  if (import.meta.env.DEV && window.location.pathname === '/') return false
  return true
}

let activeSlug: string | null = typeof window !== 'undefined' && isCleanWebRouting() ? parseWebPath(window.location.pathname).orgSlug : null
let requestedSlug: string | null = activeSlug
const listeners = new Set<() => void>()

function emit() {
  for (const l of listeners) l()
}

export function subscribeWebOrgSlug(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The org slug currently requested by the browser URL (null on `/app` or outside clean web routing). */
export function getRequestedOrgSlug(): string | null {
  return requestedSlug
}

/** The org slug used to prefix outgoing URLs in `rewrite.output`. */
export function getActiveOrgSlug(): string | null {
  return activeSlug
}

/** Updates the active org slug before an explicit org switch (`chooseOrg`) so the next navigation writes `/<slug>/...`. */
export function setActiveOrgSlug(slug: string | null) {
  activeSlug = slug
  requestedSlug = slug
}

/** Called by `rewrite.input` when the browser URL changes (initial load, Back/Forward). */
export function observeWebUrl(pathname: string): ParsedWebPath {
  const parsed = parseWebPath(pathname)
  if (parsed.orgSlug !== requestedSlug) {
    requestedSlug = parsed.orgSlug
    if (parsed.orgSlug) activeSlug = parsed.orgSlug
    emit()
  }
  return parsed
}

/**
 * Ensures the browser URL reflects the resolved org's slug (for example, replacing `/app/dorks` with `/acme/dorks`
 * once the account's orgs load).
 */
export function syncBrowserOrgSlug(slug: string | null) {
  if (!isCleanWebRouting() || !slug) return
  activeSlug = slug
  const current = parseWebPath(window.location.pathname)
  if (current.orgSlug === slug) return
  const nextPath = formatWebPath(current.innerPath, slug)
  window.history.replaceState(window.history.state, '', `${nextPath}${window.location.search}${window.location.hash}`)
  requestedSlug = slug
}
