import { useSyncExternalStore } from 'react'
import type { CloudOrg, CloudServer } from '@dorks/client'

/** A workspace inside the selected organization. Local and cloud workspaces each have their own sessions. */
export type Target = { kind: 'home' } | { kind: 'cloud'; org: CloudOrg } | { kind: 'remote'; server: CloudServer } | { kind: 'choose'; machines: CloudServer[]; home: boolean }

/** What the owner picked, remembered per home server: `orgId` null is this Mac with no cloud org (signed out). */
export interface PlaceChoice {
  orgId: string | null
  /** The workspace picked inside the org. Absent for its default. */
  machineId?: string
}

export const CLOUD_WORKSPACE = '~cloud'
export const HOME_WORKSPACE = '~home'

/** The Client can pick the Worker on either plan when the relay advertises it. */
export const hasCloudWorkspace = (org: CloudOrg) => org.cloudAvailable ?? runsOnWorker(org)

export const isPaidOrg = (org: CloudOrg) => org.plan === 'teams'

/** The org's default Worker route, including the fallback for older relays. */
export const runsOnWorker = (org: CloudOrg) =>
  org.cloudAvailable === undefined
    ? isPaidOrg(org) && (org.runtime ? org.runtime === 'cloud' : !org.personal && !org.servers.some((s) => s.kind === 'mac'))
    : org.cloudAvailable && org.runtime === 'cloud'

/** The Macs an org can switch between. Unpaired personal installs can always use their local workspace. */
export function machinesOf(org: CloudOrg, thisMacId: string | null): { home: boolean; machines: CloudServer[] } {
  if (org.cloudAvailable === undefined && org.servers.some((s) => s.kind === 'hosted')) return { home: false, machines: [] }
  const home = thisMacId ? org.servers.some((s) => s.id === thisMacId && s.kind === 'mac') || (org.cloudAvailable === undefined && org.personal) : org.personal
  return { home, machines: org.servers.filter((s) => s.kind === 'mac' && s.id !== thisMacId) }
}

/** Resolve explicit workspace choices before the org's default. */
export function resolveTarget(org: CloudOrg, thisMacId: string | null, machineId?: string): Target {
  const { home, machines } = machinesOf(org, thisMacId)
  const hosted = org.servers.find((s) => s.kind === 'hosted')
  const picked = machines.find((m) => m.id === machineId)
  if (org.cloudAvailable !== undefined) {
    if (machineId === HOME_WORKSPACE && home) return { kind: 'home' }
    if (machineId === CLOUD_WORKSPACE && hasCloudWorkspace(org)) return { kind: 'cloud', org }
    if (picked) return { kind: 'remote', server: picked }
  }
  if (hosted) return { kind: 'remote', server: hosted }
  if (runsOnWorker(org)) return { kind: 'cloud', org }
  if (picked) return { kind: 'remote', server: picked }
  if (home) return { kind: 'home' }
  if (machines.length === 1 && machines[0]!.online) return { kind: 'remote', server: machines[0]! }
  if (hasCloudWorkspace(org)) return { kind: 'cloud', org }
  return { kind: 'choose', machines, home }
}

const KEY = 'dorks.place'
const listeners = new Set<() => void>()
const NONE: PlaceChoice = { orgId: null }

function read(home: string): PlaceChoice {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null') as (PlaceChoice & { home?: string }) | null
    return v && v.home === home ? { orgId: v.orgId ?? null, machineId: v.machineId } : NONE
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

/**
 * The org picked last time, as the places last listed it, so the next start connects to it at once instead of after a round trip
 * to Dorks Cloud for the places. Only a place that does not hang on which Macs are online now is kept: the org runtime (Worker),
 * or this Mac. With nothing picked, the personal org when it was the one kept. The places read again right after, and the app
 * follows whatever they say.
 */
export function rememberedOrg(home: string, orgId: string | null, thisMacId: string | null): CloudOrg | null {
  try {
    const v = JSON.parse(localStorage.getItem(ORG_KEY) ?? 'null') as { home?: string; org?: CloudOrg } | null
    // Nothing picked means the personal org: the one kept, when it was the personal one.
    const org = v?.home === home && (orgId ? v.org?.id === orgId : v.org?.personal === true) ? v.org! : null
    const kind = org && resolveTarget(org, thisMacId).kind
    return kind === 'cloud' || kind === 'home' ? org : null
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

/** The UI API of another server, through the home server's `/api/cloud/servers/:id` (which adds the Dorks Cloud session). */
export function remoteClientConfig(home: { serverUrl: string; token: string }, serverId: string) {
  const id = encodeURIComponent(serverId)
  return { baseUrl: `${home.serverUrl}/api/cloud/servers/${id}`, token: home.token, imageBaseUrl: `${home.serverUrl}/cloud/servers/${id}` }
}

/** A Worker-run org's UI API and its realtime routes (read tokens for s2), through the home server's `/api/cloud/orgs/:id`. */
export function cloudOrgClientConfig(home: { serverUrl: string; token: string }, org: Pick<CloudOrg, 'id' | 'personal' | 'plan'>) {
  const base = `${home.serverUrl}/api/cloud/orgs/${encodeURIComponent(org.id)}`
  // Presence is a team's: a personal org has nobody else to show.
  return {
    baseUrl: base,
    token: home.token,
    // Shared images load in plain <img> tags (no owner token): through the home server's public `/cloud/orgs/:id/images/:image`.
    imageBaseUrl: `${home.serverUrl}/cloud/orgs/${encodeURIComponent(org.id)}`,
    cloud: { realtimeUrl: `${base}/realtime`, presence: !org.personal && org.plan === 'teams' },
    // The Worker reads a page from s2 in one round trip whatever its size (up to 500), and that round trip is most of the wait:
    // scrolling back through a long chat takes a third as many.
    olderPageSize: 400,
  }
}
