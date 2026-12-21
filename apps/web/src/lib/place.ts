import { useSyncExternalStore } from 'react'
import type { CloudOrg } from '@dorks/client'

/** The app uses the organization runtime once signed in. Home is the companion: the account, and this computer's local access. */
export type Target = { kind: 'home' } | { kind: 'cloud'; org: CloudOrg }

export interface PlaceChoice {
  orgId: string | null
}

export const isPaidOrg = (org: CloudOrg) => org.plan === 'teams'

export function resolveTarget(org: CloudOrg | null): Target {
  return org && org.cloudAvailable !== false ? { kind: 'cloud', org } : { kind: 'home' }
}

const KEY = 'dorks.place'
const listeners = new Set<() => void>()
const NONE: PlaceChoice = { orgId: null }

function read(home: string): PlaceChoice {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null') as (PlaceChoice & { home?: string }) | null
    return v && v.home === home ? { orgId: v.orgId ?? null } : NONE
  } catch {
    return NONE
  }
}

let cache: { home: string; raw: string | null; value: PlaceChoice } | undefined

function snapshot(home: string): PlaceChoice {
  let raw: string | null = null
  try {
    raw = localStorage.getItem(KEY)
  } catch {
    // Nothing remembered.
  }
  if (!cache || cache.home !== home || cache.raw !== raw) cache = { home, raw, value: read(home) }
  return cache.value
}

export function savePlace(home: string, choice: PlaceChoice) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ home, ...choice }))
  } catch {
    // Not remembered; it still applies until the page reloads.
    cache = { home, raw: null, value: choice }
  }
  for (const l of listeners) l()
}

const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}

/** The place picked for the home server at `home`, and a setter. */
export function usePlaceChoice(home: string): [PlaceChoice, (c: PlaceChoice) => void] {
  const choice = useSyncExternalStore(subscribe, () => snapshot(home))
  return [choice, (c) => savePlace(home, c)]
}

const ORG_KEY = 'dorks.placeOrg'

/** Last selected cloud workspace. The account and organization lists revalidate it on startup. */
export function rememberedOrg(home: string, orgId: string | null): CloudOrg | null {
  try {
    const v = JSON.parse(localStorage.getItem(ORG_KEY) ?? 'null') as { home?: string; org?: CloudOrg } | null
    const org = v?.home === home && (orgId ? v.org?.id === orgId : v.org?.personal === true) ? v.org! : null
    return resolveTarget(org).kind === 'cloud' ? org : null
  } catch {
    return null
  }
}

export function rememberOrg(home: string, org: CloudOrg) {
  try {
    const raw = JSON.stringify({ home, org })
    if (localStorage.getItem(ORG_KEY) !== raw) localStorage.setItem(ORG_KEY, raw)
  } catch {
    // Not remembered: the next start waits for the places.
  }
}

/** A Worker-run org's UI API and its realtime routes (read tokens for s2), through the companion or directly against Dorks Cloud. */
export function cloudOrgClientConfig(home: { serverUrl: string; token: string; source?: 'desktop' | 'dev' | 'web' }, org: Pick<CloudOrg, 'id' | 'personal' | 'plan'>) {
  const direct = home.source === 'web'
  const id = encodeURIComponent(org.id)
  const base = direct ? `${home.serverUrl}/v1/orgs/${id}` : `${home.serverUrl}/api/cloud/orgs/${id}`
  // Presence is a team's: a personal org has nobody else to show.
  return {
    baseUrl: base,
    token: home.token || undefined,
    ...(direct ? { credentials: 'include' as const } : {}),
    // Shared images load in plain <img> tags: on dorks.build the same-site session cookie reaches api.dorks.build directly;
    // in desktop mode they go through the companion's public `/cloud/orgs/:id/images/:image`.
    imageBaseUrl: direct ? `${base}/api` : `${home.serverUrl}/cloud/orgs/${id}`,
    cloud: { realtimeUrl: direct ? `${home.serverUrl}/v1/realtime/orgs/${id}` : `${base}/realtime`, presence: !org.personal && org.plan === 'teams' },
    // Cloud stores streaming deltas as separate events. A deeper first page gives the thread enough messages
    // to open in one read while the render window still caps how many blocks mount.
    pageSize: 160,
    olderPageSize: 400,
  }
}
