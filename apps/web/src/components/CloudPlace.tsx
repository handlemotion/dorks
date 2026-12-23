import { createContext, useContext, useEffect, useMemo, useSyncExternalStore, type ReactNode } from 'react'
import {
  createClient,
  type CloudInvitation,
  type CloudOrg,
  type CloudPlaces,
  type CloudStatus,
  type AppError,
  type DorksClient,
  type QueryState,
  type Store,
  personalWorkspaceName,
} from '@dorks/client'
import { useStoreValue } from '@dorks/client/react'
import { cloudOrgClientConfig, isPaidOrg, rememberedOrg, rememberOrg, resolveTarget, usePlaceChoice, type Target } from '../lib/place'
import type { Connection } from '../lib/connection'
import { getRequestedOrgSlug, isCleanWebRouting, setActiveOrgSlug, subscribeWebOrgSlug, syncBrowserOrgSlug } from '../lib/webRouting'

export interface CloudPlace {
  /** The companion client (or direct Dorks Cloud account client in browser mode) holds the signed-in account across org switches. */
  home: DorksClient
  development: boolean
  /** True when running directly in a browser against Dorks Cloud with no local companion. */
  directCloud: boolean
  /** The local macOS companion server connection, when running in desktop or local dev mode. */
  companion?: { baseUrl: string; token: string }
  /** Non-null when the browser URL names an org slug this account does not belong to. */
  missingSlug: string | null
  cloud: CloudStatus | undefined
  cloudError: AppError | undefined
  places: CloudPlaces | undefined
  org: CloudOrg | null
  personal: CloudOrg | null
  target: Target
  resolving: boolean
  chooseOrg(orgId: string | null): void
}

const orgKey = (org: CloudOrg | null) => org && `${org.id}:${org.personal}:${org.plan}`

export const CloudPlaceContext = createContext<CloudPlace | null>(null)

/** The cloud place, or null outside the connection gate (design demos). */
export const useCloudPlace = () => useContext(CloudPlaceContext)

const IDLE: QueryState<CloudPlaces> = { status: 'ready', data: undefined, error: undefined }
const idle: Store<QueryState<CloudPlaces>> = { getSnapshot: () => IDLE, subscribe: () => () => {} }

/** How often the places are read again while signed in: a Mac comes online, a teammate adds a server. */
const PLACES_POLL_MS = 30_000

/**
 * The org in use when signed in: the one picked, else the personal one (also when the picked one is gone: you left it, it was
 * deleted). Before the places are read, the picked org as they listed it last time (`remembered`).
 */
function pickOrg(orgId: string | null, orgs: CloudOrg[] | undefined, remembered: CloudOrg | null, personal: CloudOrg | null): CloudOrg | null {
  if (!orgs) return remembered ?? personal
  if (!orgId) return personal
  return orgs.find((o) => o.id === orgId) ?? personal
}

function resolveOrgForUrl(
  orgs: CloudOrg[] | undefined,
  urlSlug: string | null,
  choiceOrgId: string | null,
  signedIn: boolean,
  cloudLoading: boolean,
  remembered: CloudOrg | null,
  personal: CloudOrg | null,
) {
  const slugOrg = urlSlug && orgs ? (orgs.find((o) => o.slug === urlSlug || o.id === urlSlug) ?? null) : null
  const missingSlug = urlSlug && orgs && !slugOrg ? urlSlug : null
  if (missingSlug) return { org: null, missingSlug }
  if (slugOrg) return { org: slugOrg, missingSlug: null }
  const org = signedIn || (cloudLoading && remembered) ? pickOrg(choiceOrgId, orgs, remembered, personal) : null
  return { org, missingSlug: null }
}

/** Resolves the selected organization and hands its hosted client to the app. */
export function CloudPlaceProvider({ conn, children }: { conn: Connection; children: (client: DorksClient, place: CloudPlace) => ReactNode }) {
  const directCloud = conn.source === 'web'
  const home = useMemo(
    () =>
      createClient({
        baseUrl: conn.serverUrl,
        token: conn.token || undefined,
        ...(directCloud ? { credentials: 'include' as const, directCloud: true } : {}),
      }),
    [conn.serverUrl, conn.token, directCloud],
  )
  const cloudState = useStoreValue(home.cloud())
  const cloud = cloudState.data
  const signedIn = !!cloud?.user
  const placesState = useStoreValue(signedIn ? home.cloudPlaces() : idle)
  const [choice, setChoice] = usePlaceChoice(conn.serverUrl)
  const urlSlug = useSyncExternalStore(subscribeWebOrgSlug, getRequestedOrgSlug, () => null)
  useEffect(() => {
    if (!signedIn) return
    const t = setInterval(() => document.visibilityState === 'visible' && home.refreshCloudPlaces(), PLACES_POLL_MS)
    return () => clearInterval(t)
  }, [home, signedIn])

  const orgs = placesState.data?.orgs
  const personal = orgs?.find((o) => o.personal) ?? null
  const remembered = useMemo(() => (orgs || urlSlug ? null : rememberedOrg(conn.serverUrl, choice.orgId)), [orgs, urlSlug, conn.serverUrl, choice.orgId])
  const cloudLoading = cloudState.status === 'loading' && !cloud
  const { org, missingSlug } = resolveOrgForUrl(orgs, urlSlug, choice.orgId, signedIn, cloudLoading, remembered, personal)
  useEffect(() => {
    if (org && orgs) {
      rememberOrg(conn.serverUrl, org)
      if (isCleanWebRouting() && org.slug) syncBrowserOrgSlug(org.slug)
    }
  }, [org, orgs, conn.serverUrl])

  const resolving = !remembered && (cloudLoading || (signedIn && !orgs && placesState.status === 'loading'))
  const target = resolveTarget(org)
  const cloudOrg = target.kind === 'cloud' ? target.org : null
  const cloudKey = orgKey(cloudOrg)
  // The org list refreshes with new objects for the same workspace. Reuse its client until the identity or plan changes.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const client = useMemo(() => (cloudOrg ? createClient(cloudOrgClientConfig(conn, cloudOrg)) : home), [home, cloudKey, conn.serverUrl, conn.token, conn.source])
  useEffect(() => (cloudOrg && !directCloud ? home.start() : undefined), [home, cloudKey, directCloud])

  const place: CloudPlace = {
    home,
    development: conn.source === 'dev',
    directCloud,
    companion: !directCloud && conn.serverUrl && conn.token ? { baseUrl: conn.serverUrl, token: conn.token } : undefined,
    missingSlug,
    cloud,
    cloudError: cloudState.error ?? placesState.error,
    places: placesState.data,
    org,
    personal,
    target,
    resolving,
    chooseOrg: (orgId) => {
      if (isCleanWebRouting()) {
        const next = orgId ? (orgs?.find((o) => o.id === orgId) ?? null) : personal
        setActiveOrgSlug(next?.slug ?? null)
      }
      setChoice({ orgId })
    },
  }
  return <CloudPlaceContext.Provider value={place}>{children(client, place)}</CloudPlaceContext.Provider>
}

const NO_INVITES: QueryState<CloudInvitation[]> = { status: 'ready', data: [], error: undefined }
const noInvites: Store<QueryState<CloudInvitation[]>> = { getSnapshot: () => NO_INVITES, subscribe: () => () => {} }

/** Invitations waiting for the signed-in account (none signed out, or outside the gate). */
export function useCloudInvitations(): CloudInvitation[] {
  const place = useCloudPlace()
  const state = useStoreValue(place?.cloud?.user ? place.home.cloudInvitations() : noInvites)
  return (state.data ?? []).filter((i) => i.status === 'pending')
}

/**
 * Whether an org is a team: the one rule for every collaboration surface (attribution, initials, presence, members and roles,
 * invitations). A personal org has one person, and this Mac with no cloud org (null) has no one else either, so none of it shows.
 */
export const isTeamOrg = (org: CloudOrg | null | undefined): org is CloudOrg => !!org && !org.personal && isPaidOrg(org)

/** Whether the org in use is a team (`isTeamOrg`); false outside the connection gate (design demos). */
export const useIsTeamOrg = () => isTeamOrg(useCloudPlace()?.org)

/** An org's display name: the personal org is the account's workspace ("Rodrigo’s Workspace"; "Personal" when signed out). */
export const orgName = (org: CloudOrg | null, cloud: CloudStatus | undefined) => (!org || org.personal ? (personalWorkspaceName(cloud?.user) ?? 'Personal') : org.name)
