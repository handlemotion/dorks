import { useEffect, useState, type ReactNode } from 'react'
import { DorksProvider, errorMessage, useConnection, useDorksClient, useSettingsState } from '@dorks/client/react'
import { ClientDictation } from '../lib/dictation/host'
import { Button } from '@dorks/ui/button'
import { Link, useLocation, useRouter } from '@tanstack/react-router'
import { currentConnection, type Connection } from '../lib/connection'
import { installUpdate, isDesktop, onOpenRoute, onRuntimeConfig, openExternal, setWindowMode, shellConfig } from '../lib/desktop'
import { startCloudSignIn } from '../lib/cloudSignIn'
import { usePending } from '../lib/pending'
import { DorkLoader } from '@dorks/ui/dork-loader'
import { CloudPlaceProvider, type CloudPlace } from './CloudPlace'
import { DorksLogo } from './DorkFace'
import { EmptyState } from './EmptyState'
import { OrgSwitcher } from './OrgSwitcher'
import { useUpdateStatus } from './UpdatePrompt'

export function ConnectionGate({ children }: { children: ReactNode }) {
  const [conn, setConn] = useState<Connection | null>(currentConnection)
  useEffect(() => onRuntimeConfig(() => setConn(currentConnection())), [])
  const bootError = shellConfig()?.bootError
  if (bootError) {
    return (
      <GateScreen>
        <EmptyState face="sad" title="Dorks could not start" description={bootError} />
      </GateScreen>
    )
  }
  if (!conn) return isDesktop() ? <DesktopShellUpdate /> : <BrowserSignIn />
  return (
    <CloudPlaceProvider key={`${conn.serverUrl}|${conn.token}`} conn={conn}>
      {(client, place) => (
        <>
          <DesktopLinks />
          <DorksProvider key={place.target.kind === 'cloud' ? place.target.org.id : 'home'} client={client}>
            <Connected place={place}>{children}</Connected>
          </DorksProvider>
        </>
      )}
    </CloudPlaceProvider>
  )
}

/** Shown when an older desktop shell loads the hosted UI without injecting its local companion config. */
export function DesktopShellUpdate() {
  const status = useUpdateStatus()
  const { run, pending } = usePending()
  const [error, setError] = useState('')
  const canInstall = status.state === 'available' || status.state === 'failed'
  const busy = pending || status.state === 'downloading' || status.state === 'installing'
  const label =
    status.state === 'downloading'
      ? 'Downloading update…'
      : status.state === 'installing'
        ? 'Installing update…'
        : status.state === 'available' && status.ready
          ? 'Restart to update'
          : 'Update Dorks'
  return (
    <GateScreen>
      <div className="flex flex-col items-center gap-5 text-center">
        <DorksLogo size={56} />
        <div className="flex flex-col gap-1">
          <h1 className="text-sm font-medium">Update Dorks to sign in</h1>
          <p className="max-w-xs text-sm text-muted-foreground">
            {error || 'This desktop version needs a quick update to connect to your local companion and finish signing in.'}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {(canInstall || busy) && (
            <Button
              size="sm"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  setError('')
                  await installUpdate().catch((e: unknown) => setError(e instanceof Error ? e.message : 'Could not install the update.'))
                })
              }
            >
              {label}
            </Button>
          )}
          <Button size="sm" variant="outline" onClick={() => openExternal('https://dorks.build/download')}>
            Download latest
          </Button>
        </div>
      </div>
    </GateScreen>
  )
}

/** A signed-out browser redirects to /login with ?next= pointing back to the current workspace path. */
function BrowserSignIn() {
  useEffect(() => {
    const next = `${window.location.pathname}${window.location.search}`
    const target = next && next !== '/' ? `/login?next=${encodeURIComponent(next)}` : '/login?next=%2Fapp'
    const loginBase = window.location.hostname === 'dorks.build' || window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1' ? '' : 'https://dorks.build'
    window.location.replace(`${loginBase}${target}`)
  }, [])
  return <Connecting />
}

function Connected({ place, children }: { place: CloudPlace; children: ReactNode }) {
  const { pathname } = useLocation()
  if (pathname === '/auth') return children
  if (place.resolving) return <Connecting />
  if (place.cloudError && place.target.kind === 'home' && !place.development)
    return (
      <ConnectionError
        description="Dorks couldn’t reach your account. Try again."
        onRetry={() => {
          place.home.cloud().invalidate()
          place.home.refreshCloudPlaces()
        }}
      />
    )
  // Signed out of a development launch, the mock server plays the org itself (`pnpm dev:mock`).
  if (place.target.kind === 'cloud' || (place.development && !place.cloud?.user)) return <Probe>{children}</Probe>
  if (!place.cloud?.user) return place.directCloud ? <BrowserSignIn /> : <SignIn place={place} />
  if (/^\/(settings\/(account|cloud|organization|billing)|invite\/[\w-]+)$/.test(pathname)) return children
  return (
    <GateScreen>
      <EmptyState
        face="sad"
        title={place.missingSlug ? 'Workspace not found' : 'Workspace unavailable'}
        description={place.missingSlug ? `No workspace named “${place.missingSlug}” is available on this account.` : 'Choose another organization to continue.'}
      >
        <div className="flex min-w-40">
          <OrgSwitcher />
        </div>
        <Button size="sm" variant="outline" nativeButton={false} render={<Link to="/settings/$page" params={{ page: 'account' }} />}>
          Account settings
        </Button>
      </EmptyState>
    </GateScreen>
  )
}

function SignIn({ place }: { place: CloudPlace }) {
  const { run, pending } = usePending()
  const [opened, setOpened] = useState(false)
  useEffect(() => setWindowMode('onboarding'), [])
  return <SignInScreen opened={opened} pending={pending} onSignIn={() => void run(async () => (await startCloudSignIn(place.home), setOpened(true)))} />
}

/** The desktop's sign-in: the Dorks logo (the app icon's dork), a title, one line and the button. */
export function SignInScreen({ opened, pending, onSignIn }: { opened: boolean; pending?: boolean; onSignIn: () => void }) {
  return (
    <GateScreen>
      <div className="flex flex-col items-center gap-5 text-center">
        <DorksLogo size={56} />
        <div className="flex flex-col gap-1">
          <h1 className="text-sm font-medium">Sign in to Dorks</h1>
          <p className="text-sm text-muted-foreground">{opened ? 'Finish signing in in your browser.' : 'Open your hosted workspace with your Dorks account.'}</p>
        </div>
        <Button size="sm" variant="outline" disabled={pending} onClick={onSignIn}>
          {opened ? 'Open again' : 'Sign in'}
        </Button>
      </div>
    </GateScreen>
  )
}

/** While the app connects: five dorks chasing round a circle (DorkLoader), no text. */
export function Connecting() {
  return (
    <GateScreen>
      <DorkLoader label="Connecting" />
    </GateScreen>
  )
}

function ConnectionError({ description, onRetry }: { description: string; onRetry: () => void }) {
  return (
    <GateScreen>
      <EmptyState face="sad" title="Can’t connect to Dorks" description={description}>
        <Button size="sm" variant="outline" onClick={onRetry}>
          Try again
        </Button>
      </EmptyState>
    </GateScreen>
  )
}

function Probe({ children }: { children: ReactNode }) {
  const settings = useSettingsState()
  const connection = useConnection()
  const client = useDorksClient()
  const dorkId = useLocation({
    select: ({ pathname, search }) => (pathname === '/dorks' && typeof search.dork === 'string' ? search.dork : undefined),
  })
  // Start the sidebar's reads alongside settings, so the app is ready one round trip sooner.
  useEffect(() => client.prefetchApp(), [client])
  // A direct link already names the transcript. Read it while the app checks workspace settings.
  useEffect(() => {
    if (settings.status === 'loading' && dorkId) client.prefetchDork(dorkId)
  }, [client, dorkId, settings.status])
  if ((connection.unauthorized || settings.status === 'error') && !settings.data) {
    return <ConnectionError description={settings.error ? errorMessage(settings.error) : 'Open Dorks again to refresh your connection.'} onRetry={() => client.settings().invalidate()} />
  }
  if (settings.status === 'loading') return <Connecting />
  // The composers' dictation, where this server offers it (docs/dictation.md).
  return <ClientDictation>{children}</ClientDictation>
}

/** Opens routes the shell receives, including the hosted sign-in callback before the workspace loads. */
function DesktopLinks() {
  const router = useRouter()
  useEffect(
    () =>
      onOpenRoute((route) => {
        if (route !== router.state.location.pathname) void router.navigate({ href: route })
      }),
    [router],
  )
  return null
}

function GateScreen({ children }: { children: ReactNode }) {
  return <main className="app-backdrop flex min-h-svh flex-col items-center justify-center gap-4 p-6 text-foreground">{children}</main>
}
