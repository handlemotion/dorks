import { useEffect, useRef } from 'react'
import { useNavigate, useRouterState } from '@tanstack/react-router'
import { toast } from 'sonner'
import { errorMessage } from '@dorks/client/react'
import { toAppError } from '@dorks/shared'
import type { DorksClient, GithubConnection } from '@dorks/client'
import { useDorksClient, useGithubConnection } from '@dorks/client/react'
import { useCloudPlace } from '../components/CloudPlace'
import { isAdminRole } from '../components/settings/access'
import { RETURN_LINKS } from '@dorks/desktop/shell'
import { isDesktop, openExternal } from './desktop'

/**
 * GitHub for a cloud org (Teams, Cloud: the dorks-cloud Worker runs it) is the Dorks Agents GitHub App, not this Mac's GitHub CLI: an
 * owner or admin installs it on a GitHub account and picks repositories, and the new-session picker lists what it reaches.
 * Installing is a round trip through the browser (GitHub's install page, then its authorize page) that ends back where it started:
 * the desktop app by its `dorks://github?from=…` link (the shell opens `from`'s screen: a new session, or Settings › Organization), a
 * plain browser at the page it left. Its authorize page also authorizes the installer's own GitHub account, so installing is the one
 * step: `handoff=1` asks Dorks Cloud to hand GitHub's code back here, where `FinishGithubAuthorization` redeems it with this app's
 * session (the browser that went to GitHub is usually not signed in to Dorks).
 */
export type GithubFrom = 'new' | 'settings'

const withHandoff = (url: string) => {
  const u = new URL(url)
  u.searchParams.set('handoff', '1')
  return u.href
}

/**
 * Where GitHub's round trip can end in this app, which then finishes it with its own session: the desktop by its `dorks://` link,
 * a plain browser in this same tab (a new tab would not have this tab's connection, kept in its sessionStorage). The phone opens
 * GitHub in the system browser, which cannot come back to it, so it asks for no handoff: Dorks Cloud links the install itself.
 */
function roundTrip(desktopLink: string, here: string) {
  if (isDesktop()) return { returnTo: withHandoff(desktopLink), open: openExternal }
  if (window.__DORKS_PHONE__) return { returnTo: here, open: openExternal }
  return { returnTo: withHandoff(here), open: (url: string) => window.location.assign(url) }
}

/** Opens GitHub's page to install the Dorks Agents app for the org (or pick more repositories in it). */
export async function connectGithub(actions: DorksClient['actions'], from: GithubFrom) {
  const trip = roundTrip(RETURN_LINKS.github(from), window.location.href)
  trip.open(await actions.githubInstallUrl(trip.returnTo))
}

/** Opens GitHub's page to authorize the member's own GitHub account, which their sessions commit and open pull requests as. */
export async function authorizeGithub(actions: DorksClient['actions']) {
  const trip = roundTrip(RETURN_LINKS.github('settings'), window.location.origin + window.location.pathname)
  trip.open(await actions.githubAuthorizeUrl(trip.returnTo))
}

/**
 * A refusal only the member's own GitHub authorization lifts (a repository session they would commit in): shown with Authorize, which
 * starts it, instead of an error that comes back on every send. False for anything else, for the caller to show.
 */
export function showAuthorizeGithub(e: unknown, github: CloudGithub | null, actions: DorksClient['actions']): boolean {
  const error = toAppError(e)
  if (error.code !== 'onboarding_incomplete' || github?.connection?.memberAccount !== null || !/GitHub account/.test(error.message)) return false
  toast.error(error.message, {
    id: 'authorize-github',
    action: { label: 'Authorize', onClick: () => void authorizeGithub(actions).catch((err: unknown) => toast.error(errorMessage(err))) },
  })
  return true
}

/** Mounted where a GitHub round trip can end (`FinishGithubAuthorization`): a cloud org's screens. */
export function FinishGithubAuthorization() {
  const github = useCloudGithub()
  const { actions } = useDorksClient()
  useFinishGithubAuthorization(actions, !!github)
  return null
}

/**
 * The app's end of a GitHub round trip it handed off (`handoff=1`, and the desktop's member authorization): Dorks Cloud sends
 * GitHub's code and state back (the desktop by `dorks://github?from=…&code&state`, which the shell opens as that screen with both;
 * a browser by redirect), and this finishes with the app's session, then drops them from the address.
 */
function useFinishGithubAuthorization(actions: DorksClient['actions'], ready: boolean) {
  const search = useRouterState({ select: (s) => s.location.searchStr })
  const navigate = useNavigate()
  const sent = useRef('')
  useEffect(() => {
    // The desktop shell opens a route with both; a browser's redirect puts them before the hash the router reads.
    const routed = new URLSearchParams(search)
    const page = new URLSearchParams(window.location.search)
    const params = routed.get('code') ? routed : page
    const code = params.get('code')
    const state = params.get('state')
    if (!ready || !code || !state || sent.current === state) return
    sent.current = state
    if (params === routed) void navigate({ to: '.', search: {}, replace: true })
    else {
      for (const key of ['code', 'state', 'handoff']) page.delete(key)
      window.history.replaceState(window.history.state, '', `${window.location.pathname}${page.size ? `?${page}` : ''}${window.location.hash}`)
    }
    actions.finishGithubAuthorization(code, state).then(
      ({ account, installation }) => {
        const as = account ? `Committing and opening pull requests as @${account}` : undefined
        if (installation) toast.success(`Connected ${installation}`, { description: as })
        else if (as) toast.success(as)
      },
      (e: unknown) => toast.error(errorMessage(e)),
    )
  }, [search, ready, actions, navigate])
}

/** Where to add repositories: GitHub's settings page of the org's first working installation. */
export const manageUrlOf = (connection: GithubConnection | undefined) => connection?.installations.find((i) => !i.suspended && i.manageUrl)?.manageUrl

export interface CloudGithub {
  connection: GithubConnection | undefined
  /** May install the app or change it (an owner or admin of the org). */
  admin: boolean
}

/**
 * The org's GitHub App connection when the app shows a Worker-run org, else null (a Mac uses its GitHub CLI). While it is shown, the
 * window coming back to the front (from GitHub, where repositories were added) reads the connection and the repositories again.
 */
export function useCloudGithub(): CloudGithub | null {
  const place = useCloudPlace()
  const cloud = place?.target.kind === 'cloud'
  const { actions } = useDorksClient()
  const state = useGithubConnection(cloud)
  useEffect(() => {
    if (!cloud) return
    const onFocus = () => void actions.refreshGithub().catch(() => {})
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [cloud, actions])
  if (!cloud) return null
  return { connection: state?.data, admin: isAdminRole(place?.org?.role) }
}
