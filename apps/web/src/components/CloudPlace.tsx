import { createContext, useContext, useEffect, useMemo, type ReactNode } from 'react'
import {
  createClient,
  type CloudInvitation,
  type CloudOrg,
  type CloudPlaces,
  type CloudServer,
  type CloudStatus,
  type DorksClient,
  type QueryState,
  type Settings,
  type Store,
  personalWorkspaceName,
} from '@dorks/client'
import { useStoreValue } from '@dorks/client/react'
import { cloudOrgClientConfig, isPaidOrg, rememberedOrg, rememberOrg, remoteClientConfig, resolveTarget, usePlaceChoice, type PlaceChoice, type Target } from '../lib/place'

/**
 * Dorks Cloud places (docs/mobile.md, "Desktop: Dorks Cloud"): the account's orgs, read from the home server (the one the app was
 * started against, which holds the cloud session), the org picked and the server it lands on. The app's client points at that server:
 * the home client itself, or another server through the home server's `/api/cloud/servers/:id`.
 */
export interface CloudPlace {
  /** The home server's client: the cloud account and its places live there, whatever server the app shows. */
  home: DorksClient
  cloud: CloudStatus | undefined
  places: CloudPlaces | undefined
  /** This server's id in the cloud (the phone link's), when paired: one of its org's Macs. */
  thisMacId: string | null
  /** The org in use; null when signed out (or the cloud is off): this Mac on its own. */
  org: CloudOrg | null
  personal: CloudOrg | null
  target: Target
  /** True until the picked org and its servers are known (no flash of the wrong server). */
  resolving: boolean
  chooseOrg(orgId: string | null): void
  /** Workspace inside the org. Undefined selects its default. */
  chooseMachine(machineId: string | undefined): void
}

const cloudOrgOf = (target: Target) => (target.kind === 'cloud' ? target.org : null)
const orgKey = (org: CloudOrg | null) => org && `${org.id}:${org.personal}:${org.plan}`

/** The client of another server (through this one), or of an org the Worker runs; null for this Mac's own. */
function placeClient(conn: { serverUrl: string; token: string }, remoteId: string | null, cloudOrg: CloudOrg | null) {
  if (remoteId) return createClient(remoteClientConfig(conn, remoteId))
  if (cloudOrg) return createClient(cloudOrgClientConfig(conn, cloudOrg))
  return null
}

const CTX = createContext<CloudPlace | null>(null)

/** The cloud place, or null outside the connection gate (design demos). */
export const useCloudPlace = () => useContext(CTX)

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

function targetOf(org: CloudOrg | null, thisMacId: string | null, choice: PlaceChoice): Target {
  return org ? resolveTarget(org, thisMacId, org.id === choice.orgId ? choice.machineId : undefined) : { kind: 'home' }
}

/** Resolves the place for `home` and hands its server's client to `children`. */
export function CloudPlaceProvider({ conn, children }: { conn: { serverUrl: string; token: string }; children: (client: DorksClient, place: CloudPlace) => ReactNode }) {
  const home = useMemo(() => createClient({ baseUrl: conn.serverUrl, token: conn.token }), [conn.serverUrl, conn.token])
  const cloudState = useStoreValue(home.cloud())
  const cloud = cloudState.data
  const signedIn = !!cloud?.user
  const placesState = useStoreValue(signedIn ? home.cloudPlaces() : idle)
  const thisMacId = useStoreValue(home.phone()).data?.macId ?? null
  const [choice, setChoice] = usePlaceChoice(conn.serverUrl)
  useEffect(() => {
    if (!signedIn) return
    const t = setInterval(() => document.visibilityState === 'visible' && home.refreshCloudPlaces(), PLACES_POLL_MS)
    return () => clearInterval(t)
  }, [home, signedIn])

  const orgs = placesState.data?.orgs
  const personal = orgs?.find((o) => o.personal) ?? null
  // Until the places are read (a round trip to Dorks Cloud), the org picked last time, as they listed it then: the app connects to
  // it at once. Signed out after all, or the org gone, the app moves when the cloud status or the places say so.
  const remembered = useMemo(() => (orgs ? null : rememberedOrg(conn.serverUrl, choice.orgId, thisMacId)), [orgs, conn.serverUrl, choice.orgId, thisMacId])
  const cloudLoading = cloudState.status === 'loading' && !cloud
  const org = signedIn || (cloudLoading && remembered) ? pickOrg(choice.orgId, orgs, remembered, personal) : null
  useEffect(() => {
    if (org && orgs) rememberOrg(conn.serverUrl, org)
  }, [org, orgs, conn.serverUrl])
  // An older server has no /api/cloud: it answers an error, and the app stays on it.
  const resolving = !!choice.orgId && !remembered && (cloudLoading || (signedIn && !orgs && placesState.status === 'loading'))
  const target = targetOf(org, thisMacId, choice)
  const remoteId = target.kind === 'remote' ? target.server.id : null
  const cloudOrg = cloudOrgOf(target)
  // Keyed by the org's id and team-ness: the places poll hands a new object every 30 s for the same org.
  const cloudKey = orgKey(cloudOrg)
  // Not by `conn` itself: the desktop shell hands a new one with the same values whenever it republishes its config (a theme change),
  // and a new client drops every transcript it holds, a starting session's first message with them.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const client = useMemo(() => placeClient(conn, remoteId, cloudOrg) ?? home, [home, remoteId, cloudKey, conn.serverUrl, conn.token])
  // The home server's live stream is what tells the app its cloud session changed (signed out, expired: `{t: "settings"}`). While
  // the app shows another server, or asks which Mac to connect to, no DorksProvider runs it, so it runs here.
  const homeShown = target.kind === 'home' && !resolving
  // It holds the stream rather than opening and closing it: when the app comes back to the home server, its DorksProvider holds the
  // same stream, and letting go here must not close it under the screen (which then froze on whatever it last read).
  useEffect(() => (homeShown ? undefined : home.start()), [home, homeShown])

  const place: CloudPlace = {
    home,
    cloud,
    places: placesState.data,
    thisMacId,
    org,
    personal,
    target,
    resolving,
    chooseOrg: (orgId) => setChoice({ orgId }),
    chooseMachine: (machineId) => setChoice({ orgId: org?.id ?? choice.orgId, machineId }),
  }
  return <CTX.Provider value={place}>{children(client, place)}</CTX.Provider>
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
  return useStoreValue(place ? place.home.settings() : noSettings).data?.github.login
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

/** The server the app shows, when it is not this one. */
export const remoteServer = (place: CloudPlace | null): CloudServer | null => (place?.target.kind === 'remote' ? place.target.server : null)
