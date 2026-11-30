import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import type { VerificationAllowance, VerificationBuild, VerificationColumn, VerificationMeter, VerificationNeonProject, VerificationStrategy, VerificationView } from '@dorks/client'
import { ApiError } from '@dorks/client'
import { useDorksClient } from '@dorks/client/react'
import { Button } from '@dorks/ui/button'
import { SettingsMeterRow } from './kit/meter'
import { SettingsFeatureCard } from './kit/feature'
import { EmptyState } from '../EmptyState'
import { Switch } from '@dorks/ui/switch'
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
  useSettingsForm,
} from './kit'

// Settings › Verification (dorks-cloud src/prodlike): sessions test against a scrubbed copy of production, each on a database branch of
// its own. Production is any Postgres. Hosted comes first (Dorks keeps the copy in a project of the team's own; the setup agent finds
// the database, the owner gives a read-only URL once in a secure form); keeping the copies in the team's own Neon account is the
// alternative. How the data is kept is said on the page, as facts the engine enforces (build.ts, setup.ts). Dorks Teams, with a
// monthly allowance (spans and errors, and hosted data): past a limit that part pauses until the 1st, nothing is billed extra.

const tz = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
const when = (ms: number | null | undefined) => (ms ? new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : 'Never')
const STRATEGY_LABEL: Record<VerificationStrategy, string> = {
  keep: 'Keep',
  email: 'Fake email',
  name: 'Fake name',
  phone: 'Fake phone',
  address: 'Fake address',
  ip: 'Test IP',
  date: 'Year only',
  hash: 'Hash',
  redact: 'Redact',
  null: 'Empty (NULL)',
}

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
  const busy = view?.builds[0] && (view.builds[0].state === 'queued' || view.builds[0].state === 'running')
  const awaiting = view?.mode === 'hosted' && !view.source
  useEffect(() => {
    if (!busy && !awaiting) return
    const t = setInterval(() => void load(), 3000)
    return () => clearInterval(t)
  }, [busy, awaiting, load])

  if (missing || (view && !view.allowed)) return <UpgradePrompt />
  if (!view) return <SettingsPageSkeleton />
  const act = (fn: () => Promise<unknown>) => void run(async () => (await fn(), await load()))
  return <VerificationBody view={view} act={act} pending={pending} error={error} awaiting={!!awaiting} />
}

function VerificationBody({ view, act, pending, error, awaiting }: { view: VerificationView; error: string; awaiting: boolean } & Act) {
  // Disconnecting is one row, so it ends the group on screen rather than standing in a section of its own.
  const disconnect = (view.neon.connected || view.mode === 'hosted') && <DisconnectRow hosted={view.mode === 'hosted'} copied={!!view.source} act={act} pending={pending} />
  return (
    <SettingsSections>
      <Privacy view={view} />
      {!view.source && view.mode !== 'hosted' && !view.neon.connected && <Choose view={view} act={act} pending={pending} />}
      {view.neon.connected && !view.source && <PickProduction act={act} pending={pending} tail={disconnect} />}
      {awaiting && <HostedUrl view={view} act={act} pending={pending} tail={disconnect} />}
      {view.source && <Status view={view} act={act} pending={pending} tail={disconnect} />}
      <SettingsStatus error={error} />
      {view.allowance && <Allowance allowance={view.allowance} />}
      {view.source && view.rules && <Rules view={view} act={act} pending={pending} />}
    </SettingsSections>
  )
}

function DisconnectRow({ hosted, copied, act, pending }: { hosted: boolean; copied: boolean } & Act) {
  const { api } = useDorksClient()
  const leave = () => act(() => api.verificationDisconnect())
  // Hosted before the first copy: nothing to delete yet, so going back is an outlined Cancel, not a red Delete.
  if (hosted && !copied) return <SettingsButtonRow label="Cancel hosted setup" actionLabel="Cancel" variant="outline" disabled={pending} onAction={leave} />
  return (
    <SettingsRow
      label={hosted ? 'Delete the copy' : 'Disconnect Neon'}
      description={hosted ? 'Production is untouched' : 'Deletes the copies. Production is untouched'}
      control={
        <Button type="button" size="sm" variant="destructive" disabled={pending} onClick={leave}>
          {hosted ? 'Delete' : 'Disconnect'}
        </Button>
      }
    />
  )
}

type Act = { act: (fn: () => Promise<unknown>) => void; pending: boolean }
/** A row that ends the group on screen (Disconnect). */
type Tail = { tail?: ReactNode }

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
    <EmptyState figure="stack" title="Verification comes with Dorks Teams" description="Sessions test against a masked copy of production.">
      <Button size="sm" variant="outline" nativeButton={false} render={<Link to="/settings/$page" params={{ page: 'billing' }} />}>
        See plans
      </Button>
    </EmptyState>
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
      const returnTo = isDesktop() ? 'dorks://prodlike' : window.location.href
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
      graphic={<MaskedTable />}
      title="Real shape, no real people"
      description={own ? 'Dorks only reads production, and masks personal data before any session uses the copy.' : 'Dorks only reads production, and masks personal data as it copies.'}
      action={
        <Button size="sm" variant="outline" onClick={() => openExternal(VERIFICATION_DATA_DOCS)}>
          How your data is kept
        </Button>
      }
    />
  )
}

const MASKED: { real: string; masked: string }[] = [
  { real: 'Ada Lovelace', masked: 'Person 3f9a' },
  { real: 'ada@lovelace.io', masked: 'u81f2c@example.com' },
  { real: '+44 20 7946 0018', masked: '+15550192837' },
]

/** The card's graphic: a few cells of a customers table, each real value struck through over what its mask writes (scrub.ts STRATEGY_TEXT). */
function MaskedTable() {
  return (
    <div className="w-full max-w-64 overflow-hidden rounded-lg bg-surface text-xs">
      <div className="flex items-center justify-between px-3 pt-2.5 pb-1.5 text-muted-foreground">
        <span>customers</span>
        <span>masked</span>
      </div>
      {MASKED.map((r) => (
        <div key={r.real} className="flex flex-col gap-0.5 border-t border-border px-3 py-2">
          <span className="truncate text-muted-foreground/70 line-through">{r.real}</span>
          <span className="truncate text-foreground">{r.masked}</span>
        </div>
      ))}
    </div>
  )
}

function PickProduction({ act, pending, tail }: Act & Tail) {
  const { api } = useDorksClient()
  const [projects, setProjects] = useState<VerificationNeonProject[] | null>(null)
  const [url, setUrl] = useState('')
  const [advanced, setAdvanced] = useState(false)
  useEffect(() => {
    void api.verificationProjects().then(
      (r) => setProjects(r.projects.filter((p) => !p.copy)),
      () => setProjects([]),
    )
  }, [api])
  return (
    <SettingsSection title="Production">
      {/* Dorks branches it, masks personal data on the branch, checks it, and only then lets sessions branch from it. */}
      {advanced ? (
        <SettingsFormGroup id="prod-url-form" label="production url" onSubmit={() => act(() => api.verificationSource({ url: url.trim(), timezone: tz() }))}>
          <SettingsInputRow
            id="prod-url"
            label="Read-only URL"
            description="Stored encrypted, never shown again"
            type="password"
            autoComplete="off"
            placeholder="postgresql://readonly:…@host/db"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
          <SettingsButtonRow label="Copy production, masked" actionLabel="Copy" variant="default" submit disabled={!url.trim() || pending} />
          {tail}
        </SettingsFormGroup>
      ) : (
        <SettingsGroup label="production">
          {projects === null && <SettingsSkeletonRows rows={2} />}
          {projects?.length === 0 && <SettingsRow label="No projects in your Neon" />}
          {projects?.map((p) => (
            <SettingsRow
              key={p.id}
              label={p.name}
              description={[p.orgName, p.region].filter(Boolean).join(' · ')}
              control={
                <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => act(() => api.verificationSource({ projectId: p.id, timezone: tz() }))}>
                  Use as production
                </Button>
              }
            />
          ))}
          <SettingsButtonRow label="Production is on another Postgres" actionLabel="Use a Postgres URL" variant="outline" onAction={() => setAdvanced(true)} />
          {tail}
        </SettingsGroup>
      )}
    </SettingsSection>
  )
}

function HostedUrl({ view, act, pending, tail }: { view: VerificationView } & Act & Tail) {
  const { api } = useDorksClient()
  const [url, setUrl] = useState('')
  return (
    <SettingsSection title="Production">
      <SettingsFormGroup id="hosted-url-form" label="production url" onSubmit={() => act(() => api.verificationHostedUrl(url.trim(), tz()))}>
        <SettingsValueRow label="Copy kept in" value={keptIn(view)} />
        {view.previewEnv && <SettingsValueRow label="Your app's database" value={[view.previewEnv.envVar, view.previewEnv.orm].filter(Boolean).join(' · ')} mono />}
        {view.hosted.awaitingUrl && (
          <SettingsRow
            label="The setup session asks for it"
            control={
              <Button size="sm" variant="outline" render={<Link to="/dorks" search={{ dork: view.hosted.awaitingUrl.sessionId }} />}>
                Open the session
              </Button>
            }
          />
        )}
        <SettingsInputRow
          id="hosted-url"
          label="Read-only URL"
          description="Any Postgres. Stored encrypted, never shown again"
          type="password"
          autoComplete="off"
          placeholder="postgresql://readonly:…@host/db"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
        />
        <SettingsButtonRow label="Copy production, masked" actionLabel="Copy" variant="default" submit disabled={!url.trim() || pending} />
        {tail}
      </SettingsFormGroup>
    </SettingsSection>
  )
}

const BUILD_STATE: Record<VerificationBuild['state'], string> = { ready: 'Ready', failed: 'Failed', queued: 'Queued', running: 'Building…' }
const BUILD_TONE = { ready: 'success', failed: 'danger', queued: 'muted', running: 'muted' } as const

/** What the copy is made from: the Neon project, or the URL's host (the server never sends the credential). */
function copyOf(view: VerificationView) {
  if (view.source?.kind === 'neon') return 'Your Neon project'
  return view.source?.url ?? 'Your Postgres'
}
/** Where the masked copy lives: Dorks' (hosted, in a region) or the team's own Neon account. */
function keptIn(view: VerificationView) {
  if (view.mode === 'hosted') return view.hosted.region ? `Dorks · ${view.hosted.region}` : 'Dorks'
  return 'Your Neon account'
}

function Status({ view, act, pending, tail }: { view: VerificationView } & Act & Tail) {
  const { api } = useDorksClient()
  const last = view.builds[0]
  const busy = last?.state === 'queued' || last?.state === 'running'
  return (
    <SettingsSection title="Masked copy">
      <SettingsGroup label="masked copy">
        <SettingsValueRow label="Copy of" value={copyOf(view)} />
        <SettingsValueRow label="Kept in" value={keptIn(view)} />
        <SettingsValueRow
          label="Last build"
          description={buildFacts(view, last)}
          value={last ? BUILD_STATE[last.state] : 'Not built yet'}
          tone={last ? BUILD_TONE[last.state] : 'muted'}
          valueTestId="verification-state"
        />
        {last?.state === 'failed' && last.error && <SettingsRow label="Why it failed" description={last.error} />}
        <SettingsButtonRow label="Copy production again" actionLabel="Rebuild" disabled={pending || busy} onAction={() => act(() => api.verificationRebuild())} />
        <Refresh view={view} act={act} pending={pending} />
        {tail}
      </SettingsGroup>
    </SettingsSection>
  )
}

/** The last good build in one line: when, and what it masked. */
function buildFacts(view: VerificationView, last: VerificationBuild | undefined) {
  if (!view.parent) return undefined
  const stats = last?.state === 'ready' && last.stats ? ` · ${last.stats.tables} tables, ${last.stats.masked} columns masked` : ''
  return `${when(view.parent.builtAt)}${stats}`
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

function Rules({ view, act, pending }: { view: VerificationView } & Act) {
  const { api } = useDorksClient()
  const rules = view.rules!
  const [all, setAll] = useState(false)
  const [edits, setEdits] = useState<Record<string, VerificationStrategy>>({})
  const key = (c: VerificationColumn) => `${c.schema}.${c.table}.${c.column}`
  const shown = useMemo(() => rules.columns.filter((c) => all || c.flagged || c.strategy !== 'keep'), [rules.columns, all])
  // Masking edits are saved from the bottom-right toast; saving rebuilds the copy with them.
  useSettingsForm('masking', {
    dirty: Object.keys(edits).length > 0 && !pending,
    save: async () => {
      await api.verificationRules(rules.columns.map((c) => ({ schema: c.schema, table: c.table, column: c.column, strategy: edits[key(c)] ?? c.strategy })))
      setEdits({})
      act(async () => {})
    },
    reset: () => setEdits({}),
  })
  return (
    <SettingsSection title="Masking" description={`${rules.masked} of ${rules.columns.length} columns masked${rules.reviewedAt ? '' : ', by default'}. Saving rebuilds the copy.`}>
      <SettingsGroup label="masking rules">
        {shown.map((c) => (
          <SettingsSelectRow
            key={key(c)}
            label={`${c.table}.${c.column}`}
            description={c.reason || c.type}
            value={edits[key(c)] ?? c.strategy}
            options={(Object.keys(STRATEGY_LABEL) as VerificationStrategy[]).map((s) => ({ value: s, label: STRATEGY_LABEL[s] }))}
            onValueChange={(s) => setEdits((e) => ({ ...e, [key(c)]: s }))}
          />
        ))}
        <SettingsButtonRow
          label={all ? 'Every column' : 'Columns with personal data'}
          actionLabel={all ? 'Only personal columns' : 'Show all columns'}
          variant="outline"
          onAction={() => setAll((a) => !a)}
        />
      </SettingsGroup>
    </SettingsSection>
  )
}
