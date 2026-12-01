import { useCallback, useEffect, useState } from 'react'
import { Link } from '@tanstack/react-router'
import type { VerificationAllowance, VerificationMeter, VerificationView } from '@dorks/client'
import { ApiError } from '@dorks/client'
import type { VerificationRun } from '@dorks/shared'
import { useDorksClient } from '@dorks/client/react'
import { Button } from '@dorks/ui/button'
import { SettingsMeterRow } from './kit/meter'
import { SettingsFeatureCard } from './kit/feature'
import { SettingsEmptyState } from './kit/empty'
import { VerificationScene } from '../VerificationScene'
import { Switch } from '@dorks/ui/switch'
import { RETURN_LINKS } from '@dorks/desktop/shell'
import { isDesktop, openExternal } from '../../lib/desktop'
import { usePending } from '../../lib/pending'
import {
  SettingsGroup,
  SettingsGroupBody,
  SettingsButtonRow,
  SettingsFormGroup,
  SettingsInputRow,
  SettingsPageSkeleton,
  SettingsRow,
  SettingsSection,
  SettingsSections,
  SettingsSelectRow,
  SettingsSkeletonRows,
  SettingsStatus,
  SettingsValueRow,
} from './kit'

// Settings › Verification (dorks-cloud src/prodlike): sessions test against a masked copy of production, each on a database branch of
// its own. Production is each build's (its page, Verification › Production database: builds/ProductionDatabase.tsx); this page is the
// team's part only: where the copies are kept (hosted by Dorks in a region, or the team's own Neon), the nightly refresh, deleting every
// copy, and the monthly allowance (spans and errors, and hosted data): past a limit that part pauses until the 1st, nothing is billed
// extra. How the data is kept is said on the page, as facts the engine enforces (build.ts, setup.ts).

const tz = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
const when = (ms: number | null | undefined) => (ms ? new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : 'Never')
export function VerificationPage() {
  const { api } = useDorksClient()
  const [view, setView] = useState<VerificationView | null>(null)
  const [missing, setMissing] = useState(false)
  const { run, pending, error } = usePending()
  const load = useCallback(async () => {
    try {
      setView(await api.verification())
    } catch (e) {
      // A server that is not a Worker-run team (this Mac, Dorks Local) has no Verification.
      if (e instanceof ApiError && (e.status === 404 || e.status === 403)) setMissing(true)
      else throw e
    }
  }, [api])
  useEffect(() => {
    void load()
  }, [load])

  if (missing || (view && !view.allowed)) return <UpgradePrompt />
  if (!view) return <SettingsPageSkeleton />
  const act = (fn: () => Promise<unknown>) => void run(async () => (await fn(), await load()))
  return <VerificationBody view={view} act={act} pending={pending} error={error} />
}

function VerificationBody({ view, act, pending, error }: { view: VerificationView; error: string } & Act) {
  const chosen = view.mode === 'hosted' || view.neon.connected
  return (
    <SettingsSections>
      <Privacy view={view} />
      {chosen ? <Copies view={view} act={act} pending={pending} /> : <Choose view={view} act={act} pending={pending} />}
      <SettingsStatus error={error} />
      {view.allowance && <Allowance allowance={view.allowance} />}
    </SettingsSections>
  )
}

/** Where the masked copies are kept, and the team-wide actions on them. Each build's production is on that build's page. */
function Copies({ view, act, pending }: { view: VerificationView } & Act) {
  const { api } = useDorksClient()
  const hosted = view.mode === 'hosted'
  const builds = view.productions === 1 ? '1 build' : `${view.productions} builds`
  return (
    <SettingsSection title="Copies">
      <SettingsGroup label="copies">
        <SettingsValueRow label="Kept in" value={keptIn(view)} />
        <SettingsRow
          label="Production"
          description={view.productions ? `Set for ${builds}. Each build sets its own, on its page` : "Each build sets its own, on its page's Verification"}
          control={
            <Button size="sm" variant="outline" nativeButton={false} render={<Link to="/builds" />}>
              Open builds
            </Button>
          }
        />
        <Refresh view={view} act={act} pending={pending} />
        {/* Deleting is one row, so it ends the group rather than standing in a section of its own. */}
        {hosted && !view.hosted.projectId && !view.productions ? (
          <SettingsButtonRow label="Cancel hosted setup" actionLabel="Cancel" variant="outline" disabled={pending} onAction={() => act(() => api.verificationDisconnect())} />
        ) : (
          <SettingsRow
            label={hosted ? 'Delete every copy' : 'Disconnect Neon'}
            description={hosted ? "Every build's copy and production URL. Production is untouched" : 'Deletes the copies. Production is untouched'}
            control={
              <Button type="button" size="sm" variant="destructive" disabled={pending} onClick={() => act(() => api.verificationDisconnect())}>
                {hosted ? 'Delete' : 'Disconnect'}
              </Button>
            }
          />
        )}
      </SettingsGroup>
    </SettingsSection>
  )
}

type Act = { act: (fn: () => Promise<unknown>) => void; pending: boolean }

/** The 1st of next month, UTC (when the allowance resets): `Dec 1`. */
const resetDay = (ms: number) => new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' })
const count = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 })

/** This month's allowance: each part used of its limit, and what is paused past one. */
function Allowance({ allowance: a }: { allowance: VerificationAllowance }) {
  const paused = [a.paused.traces, a.paused.data].filter((p): p is string => !!p)
  return (
    <SettingsSection title="This month" description={`Resets ${resetDay(a.resetsAt)}`}>
      <SettingsGroup label="allowance">
        {paused.map((p) => (
          <SettingsGroupBody key={p} role="alert" className="text-amber-700 dark:text-amber-400">
            {p}
          </SettingsGroupBody>
        ))}
        <Meter label="Spans" meter={a.spans} />
        <Meter label="Error events" meter={a.errors} />
        {a.hosted && <Meter label="Hosted data" meter={a.hosted.storageGb} unit="GB" />}
        {a.hosted && <Meter label="Compute hours" meter={a.hosted.computeCuHours} />}
      </SettingsGroup>
    </SettingsSection>
  )
}

/** One part of the allowance: used of limit, as the kit's meter row (red once it is used up). */
function Meter({ label, meter, unit }: { label: string; meter: VerificationMeter; unit?: string }) {
  const share = meter.limit > 0 ? meter.used / meter.limit : 0
  return <SettingsMeterRow label={label} share={share} value={`${count.format(meter.used)} of ${count.format(meter.limit)}${unit ? ` ${unit}` : ''}`} />
}

function UpgradePrompt() {
  // Without Dorks Teams the page is one action: an empty state pointing to Billing, not a section holding one row.
  return (
    <SettingsEmptyState figure="plot" title="Verification comes with Dorks Teams" description="Sessions test against a masked copy of production.">
      <Button size="sm" variant="outline" nativeButton={false} render={<Link to="/settings/$page" params={{ page: 'billing' }} />}>
        See plans
      </Button>
    </SettingsEmptyState>
  )
}

function Choose({ view, act, pending }: { view: VerificationView } & Act) {
  const { api } = useDorksClient()
  const [apiKey, setApiKey] = useState('')
  const [region, setRegion] = useState('')
  const [regions, setRegions] = useState<{ id: string; name: string; default: boolean }[]>([])
  useEffect(() => {
    if (!view.hosted.available) return
    void api.verificationRegions().then(
      (r) => {
        setRegions(r.regions)
        setRegion((cur) => cur || (r.regions.find((x) => x.default) ?? r.regions[0])?.id || '')
      },
      () => {},
    )
  }, [api, view.hosted.available])
  const connect = () =>
    act(async () => {
      const returnTo = isDesktop() ? RETURN_LINKS.neon : window.location.href
      const { url } = await api.verificationConnect(returnTo)
      if (isDesktop()) openExternal(url)
      else window.location.href = url
    })
  const neon = (
    <SettingsFormGroup id="neon-key-form" label="connect neon" onSubmit={() => act(() => api.verificationApiKey(apiKey.trim()))}>
      {view.neon.oauthAvailable ? (
        <SettingsButtonRow label="Neon account" description="Not connected" actionLabel="Connect Neon" variant={view.hosted.available ? 'outline' : 'default'} disabled={pending} onAction={connect} />
      ) : (
        <>
          <SettingsInputRow id="neon-api-key" label="Neon API key" type="password" autoComplete="off" placeholder="napi_…" value={apiKey} onChange={(e) => setApiKey(e.target.value)} />
          <SettingsButtonRow label="Connect with this key" actionLabel="Connect" variant={view.hosted.available ? 'outline' : 'default'} submit disabled={!apiKey.trim() || pending} />
        </>
      )}
    </SettingsFormGroup>
  )
  return (
    <>
      {/* Any Postgres (Neon, Supabase, RDS, PlanetScale Postgres…): the setup agent finds the app's database, the owner gives a read-only
          URL once, Dorks keeps the masked copy. */}
      {view.hosted.available && (
        <SettingsSection title="Hosted by Dorks" description="Production can be any Postgres">
          <SettingsGroup label="hosted by dorks">
            {regions.length > 0 ? (
              <SettingsSelectRow label="Region" value={region} options={regions.map((r) => ({ value: r.id, label: r.name }))} onValueChange={setRegion} />
            ) : (
              <SettingsSkeletonRows rows={1} />
            )}
            <SettingsButtonRow
              label="Dorks keeps the masked copy"
              actionLabel="Use hosted"
              variant="default"
              disabled={pending || !region}
              onAction={() => act(() => api.verificationHosted(region))}
            />
          </SettingsGroup>
        </SettingsSection>
      )}
      {/* The alternative: the copies live in the team's own Neon account (Neon is what branches a copy per session in seconds). */}
      <SettingsSection title="Your Neon" description={view.hosted.available ? 'The copies stay in your account' : undefined}>
        {neon}
      </SettingsSection>
    </>
  )
}

/** The docs page on how production's data is obtained and protected (apps/docs/verification-data.mdx). */
export const VERIFICATION_DATA_DOCS = 'https://dorks.build/docs/verification-data'

/**
 * How the data is kept, at the top of the page: one card, the details on the docs page. Every claim is something dorks-cloud
 * src/prodlike enforces (build.ts masks inside the read and fails closed; setup.ts seals the URL and deletes the copy on disconnect).
 */
function Privacy({ view }: { view: VerificationView }) {
  const own = view.mode === 'connect' || (view.neon.connected && view.mode !== 'hosted')
  return (
    <SettingsFeatureCard
      graphic={<VerificationScene run={STACK} tone="white" className="h-40 w-auto max-w-full" />}
      graphicClassName="bg-emerald-600 dark:bg-emerald-700"
      title="Sessions use a masked copy of production"
      description={
        own
          ? 'Dorks copies production into your Neon with a read-only login. Names, emails, phone numbers and other personal data are replaced with fake values before any session uses the copy.'
          : 'Dorks copies production with a read-only login. Names, emails, phone numbers and other personal data are replaced with fake values during the copy, so sessions never see them.'
      }
      action={
        <Button size="sm" onClick={() => openExternal(VERIFICATION_DATA_DOCS)}>
          How your data is kept
        </Button>
      }
    />
  )
}

/** The card's graphic: Verification's stack, every floor finished (VerificationScene), white on green. */
const STACK: VerificationRun = {
  id: 'settings-card',
  status: 'done',
  baseSha: '',
  headSha: '',
  verdict: 'success',
  startedAt: 0,
  steps: ['Copy', 'Mask', 'Check', 'Branch'].map((label) => ({ label, state: 'passed' as const })),
}

/** Where the masked copies live: Dorks' (hosted, in a region) or the team's own Neon account. */
function keptIn(view: VerificationView) {
  if (view.mode === 'hosted') return view.hosted.region ? `Dorks · ${view.hosted.region}` : 'Dorks'
  return 'Your Neon account'
}

function Refresh({ view, act, pending }: { view: VerificationView } & Act) {
  const { api } = useDorksClient()
  return (
    <>
      {view.refresh && (
        <SettingsRow
          label="Rebuild nightly"
          description={view.refresh.enabled ? `${view.refresh.schedule}. Next: ${when(view.refresh.nextRunAt)}` : 'Off'}
          control={<Switch aria-label="rebuild nightly" checked={view.refresh.enabled} disabled={pending} onCheckedChange={(on) => act(() => api.verificationRefresh(on, tz()))} />}
        />
      )}
      {view.hosted.usage && !view.allowance && <SettingsValueRow label="This month" value={`${view.hosted.usage.computeHours} compute h · $${(view.hosted.usage.cents / 100).toFixed(2)}`} />}
    </>
  )
}
