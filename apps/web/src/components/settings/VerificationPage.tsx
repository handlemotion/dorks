import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from '@tanstack/react-router'
import type { VerificationAllowance, VerificationBuild, VerificationColumn, VerificationMeter, VerificationNeonProject, VerificationStrategy, VerificationView } from '@dorks/client'
import { ApiError } from '@dorks/client'
import { useDorksClient } from '@dorks/client/react'
import { Button } from '@dorks/ui/button'
import { Progress } from '@dorks/ui/progress'
import { Switch } from '@dorks/ui/switch'
import { isDesktop, openExternal } from '../../lib/desktop'
import { usePending } from '../../lib/pending'
import {
  SettingsGroup,
  SettingsGroupBody,
  SettingsSubmitButton,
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

// Settings › Verification (dorks-cloud src/prodlike): sessions test against a scrubbed copy of production, each on a database branch of
// its own. Two ways in, each a click or two: Connect Neon (the team's own Neon account; pick production), or hosted (Dorks runs a Neon
// project for the team; the setup agent finds the database, the owner gives a read-only URL once in a secure form). Dorks Teams, with a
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
  return (
    <SettingsSections>
      {!view.source && view.mode !== 'hosted' && !view.neon.connected && <Choose view={view} act={act} pending={pending} />}
      {view.neon.connected && !view.source && <PickProduction act={act} pending={pending} />}
      {awaiting && <HostedUrl view={view} act={act} pending={pending} />}
      {view.source && <Status view={view} act={act} pending={pending} />}
      <SettingsStatus error={error} />
      {view.allowance && <Allowance allowance={view.allowance} />}
      {view.source && view.rules && <Rules view={view} act={act} pending={pending} />}
      {(view.neon.connected || view.mode === 'hosted') && <Disconnect hosted={view.mode === 'hosted'} act={act} pending={pending} />}
    </SettingsSections>
  )
}

function Disconnect({ hosted, act, pending }: { hosted: boolean } & Act) {
  const { api } = useDorksClient()
  return (
    <SettingsSection title="Danger zone">
      <SettingsGroup label="disconnect">
        <SettingsRow
          label={hosted ? 'Delete the hosted copy' : 'Disconnect Neon'}
          description={
            hosted ? 'Deletes the team’s Neon project at Dorks and the refresh. Sessions test locally again.' : 'Deletes the scrubbed copies Dorks made and the refresh. Your production is untouched.'
          }
          control={
            <Button type="button" size="sm" variant="destructive" disabled={pending} onClick={() => act(() => api.verificationDisconnect())}>
              {hosted ? 'Delete' : 'Disconnect'}
            </Button>
          }
        />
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

/** One part of the allowance: used of limit, and a thin bar (red once it is used up). */
function Meter({ label, meter, unit }: { label: string; meter: VerificationMeter; unit?: string }) {
  const share = meter.limit > 0 ? Math.min(1, Math.max(0, meter.used / meter.limit)) : 0
  const value = `${count.format(meter.used)} of ${count.format(meter.limit)}${unit ? ` ${unit}` : ''}`
  return (
    <SettingsRow
      label={label}
      className="pe-4"
      control={
        <div className="flex w-full flex-col gap-1.5 @md:w-48 @md:items-end">
          <span className="text-sm tabular-nums">{value}</span>
          <Progress
            value={Math.round(share * 100)}
            aria-label={`${label} used`}
            className={`w-full [&_[data-slot=progress-track]]:h-1 ${share >= 1 ? '[&_[data-slot=progress-indicator]]:bg-destructive' : '[&_[data-slot=progress-indicator]]:bg-brand'}`}
          />
        </div>
      }
    />
  )
}

function UpgradePrompt() {
  return (
    <SettingsSections>
      <SettingsSection title="Verification">
        <SettingsGroup label="upgrade">
          <SettingsRow
            label="Comes with Dorks Teams"
            description="Sessions test against a masked copy of production. Upgrade to set it up"
            control={
              <Button size="sm" render={<Link to="/settings/$page" params={{ page: 'organization' }} />}>
                Upgrade
              </Button>
            }
          />
        </SettingsGroup>
      </SettingsSection>
    </SettingsSections>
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
  return (
    <>
      {/* Production on Neon: sign in, then pick the production project; masking, the first copy and the nightly refresh follow. */}
      <SettingsSection
        title="Your Neon"
        actions={
          view.neon.oauthAvailable ? (
            <Button type="button" size="sm" disabled={pending} onClick={connect}>
              Connect Neon
            </Button>
          ) : (
            <SettingsSubmitButton form="neon-key-form" label="Connect" disabled={!apiKey.trim()} pending={pending} />
          )
        }
      >
        <SettingsFormGroup id="neon-key-form" label="connect neon" onSubmit={() => act(() => api.verificationApiKey(apiKey.trim()))}>
          {view.neon.oauthAvailable ? (
            <SettingsRow label="Neon account" description="Not connected" />
          ) : (
            <SettingsInputRow id="neon-api-key" label="Neon API key" type="password" autoComplete="off" placeholder="napi_…" value={apiKey} onChange={(e) => setApiKey(e.target.value)} />
          )}
        </SettingsFormGroup>
      </SettingsSection>
      {/* No Neon account: the setup agent finds the app's database, the owner gives a read-only URL once, Dorks keeps the copy. */}
      {view.hosted.available && (
        <SettingsSection
          title="Hosted by Dorks"
          actions={
            <Button type="button" size="sm" disabled={pending || !region} onClick={() => act(() => api.verificationHosted(region))}>
              Use hosted
            </Button>
          }
        >
          <SettingsGroup label="hosted by dorks">
            {regions.length > 0 ? (
              <SettingsSelectRow label="Region" value={region} options={regions.map((r) => ({ value: r.id, label: r.name }))} onValueChange={setRegion} />
            ) : (
              <SettingsSkeletonRows rows={1} />
            )}
          </SettingsGroup>
        </SettingsSection>
      )}
    </>
  )
}

function PickProduction({ act, pending }: Act) {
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
    <SettingsSection
      title="Production"
      actions={
        advanced ? (
          <SettingsSubmitButton form="prod-url-form" label="Copy" disabled={!url.trim()} pending={pending} />
        ) : (
          <Button type="button" size="sm" variant="ghost" onClick={() => setAdvanced(true)}>
            Not on Neon
          </Button>
        )
      }
    >
      {/* Dorks branches it, masks personal data on the branch, checks it, and only then lets sessions branch from it. */}
      {advanced ? (
        <SettingsFormGroup id="prod-url-form" label="production url" onSubmit={() => act(() => api.verificationSource({ url: url.trim(), timezone: tz() }))}>
          <SettingsInputRow
            id="prod-url"
            label="Read-only Postgres URL"
            description="Stored sealed, never shown again"
            type="password"
            autoComplete="off"
            placeholder="postgresql://readonly:…@host/db"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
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
        </SettingsGroup>
      )}
    </SettingsSection>
  )
}

function HostedUrl({ view, act, pending }: { view: VerificationView } & Act) {
  const { api } = useDorksClient()
  const [url, setUrl] = useState('')
  return (
    <SettingsSection title="Production" actions={<SettingsSubmitButton form="hosted-url-form" label="Copy" disabled={!url.trim()} pending={pending} />}>
      <SettingsFormGroup id="hosted-url-form" label="production url" onSubmit={() => act(() => api.verificationHostedUrl(url.trim(), tz()))}>
        <SettingsValueRow label="Hosted by Dorks" value={view.hosted.region ?? 'Default region'} />
        {view.previewEnv && <SettingsValueRow label="Found by the setup agent" value={[view.previewEnv.envVar, view.previewEnv.orm].filter(Boolean).join(' · ')} mono />}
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
          label="Read-only Postgres URL"
          description="Stored sealed, never shown again"
          type="password"
          autoComplete="off"
          placeholder="postgresql://readonly:…@host/db"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
        />
      </SettingsFormGroup>
    </SettingsSection>
  )
}

const BUILD_STATE: Record<VerificationBuild['state'], string> = { ready: 'Ready', failed: 'Failed: sessions keep the copy they had', queued: 'Queued', running: 'Building…' }
const BUILD_TONE = { ready: 'success', failed: 'danger', queued: 'muted', running: 'muted' } as const

function sourceLabel(view: VerificationView) {
  if (view.source?.kind === 'neon') return 'Your Neon project'
  if (view.mode === 'hosted') return view.hosted.region ? `Hosted by Dorks · ${view.hosted.region}` : 'Hosted by Dorks'
  return 'A Postgres URL, copied into your Neon'
}

function Status({ view, act, pending }: { view: VerificationView } & Act) {
  const { api } = useDorksClient()
  const last = view.builds[0]
  const busy = last?.state === 'queued' || last?.state === 'running'
  return (
    <SettingsSection
      title="Production copy"
      actions={
        <Button type="button" size="sm" variant="outline" disabled={pending || busy} onClick={() => act(() => api.verificationRebuild())}>
          Rebuild now
        </Button>
      }
    >
      <SettingsGroup label="status">
        <SettingsValueRow label="Production" value={sourceLabel(view)} />
        <SettingsValueRow
          label="Scrubbed copy"
          description={view.parent ? `Built ${when(view.parent.builtAt)}` : undefined}
          value={last ? BUILD_STATE[last.state] : 'Not built yet'}
          tone={last ? BUILD_TONE[last.state] : 'muted'}
          valueTestId="verification-state"
        />
        {last && <LastBuild build={last} />}
        <Refresh view={view} act={act} pending={pending} />
      </SettingsGroup>
    </SettingsSection>
  )
}

function LastBuild({ build }: { build: VerificationBuild }) {
  if (build.state === 'failed' && build.error) return <SettingsRow label="Why" description={build.error} />
  if (build.state !== 'ready' || !build.stats) return null
  return <SettingsValueRow label="Last build" value={`${build.stats.tables} tables · ${build.stats.masked} masked columns · ${Math.round(build.stats.ms / 100) / 10} s`} />
}

function Refresh({ view, act, pending }: { view: VerificationView } & Act) {
  const { api } = useDorksClient()
  return (
    <>
      {view.refresh && (
        <SettingsRow
          label="Refresh nightly"
          description={view.refresh.enabled ? `${view.refresh.schedule}. Next: ${when(view.refresh.nextRunAt)}` : 'Off: the copy stays as it is'}
          control={<Switch aria-label="refresh nightly" checked={view.refresh.enabled} disabled={pending} onCheckedChange={(on) => act(() => api.verificationRefresh(on, tz()))} />}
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
  const changed = Object.keys(edits).length > 0
  return (
    <SettingsSection
      title="Masking"
      description={`${rules.masked} of ${rules.columns.length} columns masked${rules.reviewedAt ? '' : ', by default'}`}
      actions={
        <>
          <Button type="button" size="sm" variant="ghost" onClick={() => setAll((a) => !a)}>
            {all ? 'Only personal columns' : 'All columns'}
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={pending || !changed}
            onClick={() =>
              act(async () => {
                await api.verificationRules(rules.columns.map((c) => ({ schema: c.schema, table: c.table, column: c.column, strategy: edits[key(c)] ?? c.strategy })))
                setEdits({})
              })
            }
          >
            Save and rebuild
          </Button>
        </>
      }
    >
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
      </SettingsGroup>
    </SettingsSection>
  )
}
