import { createContext, useContext, useEffect, useMemo, type ReactNode } from 'react'
import {
  createClient,
  type CloudInvitation,
  type CloudOrg,
  type CloudPlaces,
  type CloudStatus,
  type AppError,
  type DorksClient,
  type QueryState,
  type Settings,
  type Store,
  personalWorkspaceName,
} from '@dorks/client'
import { useStoreValue } from '@dorks/client/react'
import { cloudOrgClientConfig, isPaidOrg, rememberedOrg, rememberOrg, resolveTarget, usePlaceChoice, type Target } from '../lib/place'
import type { Connection } from '../lib/connection'

export interface CloudPlace {
  /** The companion client holds the signed-in account across organization switches. */
  home: DorksClient
  development: boolean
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

/** Resolves the selected organization and hands its hosted client to the app. */
export function CloudPlaceProvider({ conn, children }: { conn: Connection; children: (client: DorksClient, place: CloudPlace) => ReactNode }) {
  const home = useMemo(() => createClient({ baseUrl: conn.serverUrl, token: conn.token }), [conn.serverUrl, conn.token])
  const cloudState = useStoreValue(home.cloud())
  const cloud = cloudState.data
  const signedIn = !!cloud?.user
  const placesState = useStoreValue(signedIn ? home.cloudPlaces() : idle)
  const [choice, setChoice] = usePlaceChoice(conn.serverUrl)
  useEffect(() => {
    if (!signedIn) return
    const t = setInterval(() => document.visibilityState === 'visible' && home.refreshCloudPlaces(), PLACES_POLL_MS)
    return () => clearInterval(t)
  }, [home, signedIn])

  const orgs = placesState.data?.orgs
  const personal = orgs?.find((o) => o.personal) ?? null
  const remembered = useMemo(() => (orgs ? null : rememberedOrg(conn.serverUrl, choice.orgId)), [orgs, conn.serverUrl, choice.orgId])
  const cloudLoading = cloudState.status === 'loading' && !cloud
  const org = signedIn || (cloudLoading && remembered) ? pickOrg(choice.orgId, orgs, remembered, personal) : null
  useEffect(() => {
    if (org && orgs) rememberOrg(conn.serverUrl, org)
  }, [org, orgs, conn.serverUrl])

  const resolving = !remembered && (cloudLoading || (signedIn && !orgs && placesState.status === 'loading'))
  const target = resolveTarget(org)
  const cloudOrg = target.kind === 'cloud' ? target.org : null
  const cloudKey = orgKey(cloudOrg)
  // The org list refreshes with new objects for the same workspace. Reuse its client until the identity or plan changes.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const client = useMemo(() => (cloudOrg ? createClient(cloudOrgClientConfig(conn, cloudOrg)) : home), [home, cloudKey, conn.serverUrl, conn.token])
  useEffect(() => (cloudOrg ? home.start() : undefined), [home, cloudKey])

  const place: CloudPlace = {
    home,
    development: conn.source === 'dev',
    cloud,
    cloudError: cloudState.error ?? placesState.error,
    places: placesState.data,
    org,
    personal,
    target,
    resolving,
    chooseOrg: (orgId) => setChoice({ orgId }),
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

const NO_SETTINGS: QueryState<Settings> = { status: 'ready', data: undefined, error: undefined }
const noSettings: Store<QueryState<Settings>> = { getSnapshot: () => NO_SETTINGS, subscribe: () => () => {} }

/**
 * Your own GitHub login, from the home server (this computer's GitHub CLI), whatever org is shown: an org's server answers with the
 * org's GitHub connection, never yours, so the personal workspace's picture would go blank there.
 */
export function useHomeGithubLogin(): string | null | undefined {
  const place = useCloudPlace()
  return useStoreValue(place?.development ? place.home.settings() : noSettings).data?.github.login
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
