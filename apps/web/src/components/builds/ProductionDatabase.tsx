import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from '@tanstack/react-router'
import type { BuildProductionView, BuildView, VerificationColumn, VerificationNeonProject, VerificationStrategy } from '@dorks/client'
import { ApiError } from '@dorks/client'
import { useDorksClient } from '@dorks/client/react'
import { Dialog, DialogContent } from '@dorks/ui/dialog'
import { Button } from '@dorks/ui/button'
import { usePending } from '../../lib/pending'
import { SettingsButtonRow, SettingsFormGroup, SettingsGroup, SettingsInputRow, SettingsRow, SettingsSelectRow, SettingsSkeletonRows, SettingsStatus, SettingsValueRow } from '../settings/kit'

import { SettingsDialogHeader } from '../settings/kit/dialog'

// The build's production database (dorks-cloud src/prodlike/setup.ts): what this build's sessions get a masked copy of, each on a
// branch of its own. Production is the build's, not the team's: Settings › Verification only says where the copies are kept. The
// read-only URL goes in once, sealed, never shown again; the setup session's secure form sets the same thing. Cloud teams only: a
// server without it (this Mac, an older cloud) answers 404 and the group is left out.

const tz = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
const when = (ms: number) => new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })

const STATE: Record<BuildProductionView['state'], { label: string; tone: 'success' | 'danger' | 'muted' }> = {
  none: { label: 'Not set', tone: 'muted' },
  awaiting: { label: 'Waiting for the URL', tone: 'muted' },
  copying: { label: 'Copying…', tone: 'muted' },
  ready: { label: 'Ready', tone: 'success' },
  failed: { label: 'Failed', tone: 'danger' },
}

/** The build's production, loaded and kept fresh while a copy runs. null when unavailable. */
function useBuildProduction(buildId: string) {
  const { api } = useDorksClient()
  const [view, setView] = useState<BuildProductionView | null | undefined>(undefined)
  const load = useCallback(async () => {
    try {
      setView(await api.buildProduction(buildId))
    } catch (e) {
      if (e instanceof ApiError && (e.status === 404 || e.status === 403)) setView(null)
      else throw e
    }
  }, [api, buildId])
  useEffect(() => {
    void load()
  }, [load])
  const live = view?.state === 'copying' || view?.state === 'awaiting'
  useEffect(() => {
    if (!live) return
    const t = setInterval(() => void load(), 3000)
    return () => clearInterval(t)
  }, [live, load])
  return { view, setView, load }
}

/** What the copy is made from: the URL's host (the server never sends the credential), or the team's Neon project. */
const sourceOf = (v: BuildProductionView) => (v.source?.kind === 'url' ? v.source.host : v.source?.kind === 'neon' ? 'Your Neon project' : undefined)

function facts(v: BuildProductionView) {
  const last = v.copies.find((c) => c.state === 'ready')
  if (v.state === 'ready' && v.parent) return `${sourceOf(v)} · copied ${when(v.parent.builtAt)}${last?.stats ? ` · ${last.stats.tables} tables, ${last.stats.masked} columns masked` : ''}`
  return sourceOf(v)
}

/** The copy's state is visible on the build; connection and masking settings live in the dialog. */
export function ProductionDatabase({ build }: { build: BuildView }) {
  const { view, setView } = useBuildProduction(build.id)
  const [open, setOpen] = useState(false)
  if (view === null) return null
  if (view === undefined) return <SettingsSkeletonRows rows={1} />
  const state = STATE[view.state]
  return (
    <>
      <SettingsButtonRow
        label="Production database"
        description={<span data-testid="production-state">{state.label}</span>}
        actionLabel={view.state === 'none' ? 'Set up' : 'Manage'}
        onAction={() => setOpen(true)}
      />
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="flex max-h-dvh flex-col">
          <SettingsDialogHeader title="Production database" />
          <div data-slot="dialog-body" className="grid min-h-0 auto-rows-max content-start gap-3 overflow-y-auto">
            <ProductionSettings build={build} view={view} setView={setView} />
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}

function ProductionSettings({ build, view, setView }: { build: BuildView; view: BuildProductionView; setView: (view: BuildProductionView) => void }) {
  const { api } = useDorksClient()
  const { run, pending, error } = usePending()
  const [url, setUrl] = useState('')
  const [showMasking, setShowMasking] = useState(false)
  const act = (fn: () => Promise<BuildProductionView>) => void run(async () => setView(await fn()))
  const state = STATE[view.state]
  const set = view.source !== null
  const envVar = build.previewEnv?.envVar
  return (
    <>
      <SettingsFormGroup
        id="production-url-form"
        label="production database"
        onSubmit={() =>
          act(async () => {
            const next = await api.buildProductionSource(build.id, { url: url.trim(), timezone: tz() })
            setUrl('')
            return next
          })
        }
      >
        <SettingsValueRow label="Masked copy" description={facts(view)} value={state.label} tone={state.tone} />
        {view.state === 'failed' && view.error && (
          <SettingsRow label="Why it failed" description={view.parent ? `${view.error}. Sessions keep the copy from ${when(view.parent.builtAt)}.` : view.error} />
        )}
        {view.awaitingUrl && (
          <SettingsRow
            label="A setup session asks for it"
            control={
              <Button size="sm" variant="outline" nativeButton={false} render={<Link to="/dorks" search={{ dork: view.awaitingUrl.sessionId }} />}>
                Open the session
              </Button>
            }
          />
        )}
        {view.mode === 'connect' && !set && <NeonProjects act={(projectId) => act(() => api.buildProductionSource(build.id, { projectId, timezone: tz() }))} pending={pending} />}
        <SettingsInputRow
          id="production-url"
          label={set ? 'Replace the read-only URL' : 'Read-only URL'}
          description={`Any Postgres. Stored encrypted, never shown again${envVar ? `. Sessions get a masked copy as ${envVar}` : ''}`}
          type="password"
          autoComplete="off"
          placeholder="postgresql://readonly:…@host/db"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
        />
        <SettingsButtonRow label="Copy production, masked" actionLabel={set ? 'Replace' : 'Copy'} variant={set ? 'outline' : 'default'} submit disabled={!url.trim() || pending} />
        {set && (
          <SettingsButtonRow label="Copy production again" actionLabel="Copy again" disabled={pending || view.state === 'copying'} onAction={() => act(() => api.buildProductionCopy(build.id))} />
        )}
        {set && (
          <SettingsRow
            label="Remove production"
            description="Deletes this build's copy and its URL. Production is untouched"
            control={
              <Button type="button" size="sm" variant="destructive" disabled={pending} onClick={() => act(() => api.buildProductionRemove(build.id))}>
                Remove
              </Button>
            }
          />
        )}
      </SettingsFormGroup>
      {view.rules && (
        <SettingsGroup label="Masking rules">
          <SettingsButtonRow label="Masking rules" actionLabel={showMasking ? 'Hide rules' : 'Show rules'} disabled={pending} onAction={() => setShowMasking(!showMasking)} />
          {showMasking && <MaskingRules rules={view.rules} pending={pending} onSave={(rules) => run(async () => setView(await api.buildProductionRules(build.id, rules)))} />}
        </SettingsGroup>
      )}
      <SettingsStatus error={error} />
    </>
  )
}

/** With the team's own Neon: its projects, any of which can be this build's production (branched in place, no URL). */
function NeonProjects({ act, pending }: { act: (projectId: string) => void; pending: boolean }) {
  const { api } = useDorksClient()
  const [projects, setProjects] = useState<VerificationNeonProject[] | null>(null)
  useEffect(() => {
    void api.verificationProjects().then(
      (r) => setProjects(r.projects.filter((p) => !p.copy)),
      () => setProjects([]),
    )
  }, [api])
  if (projects === null) return <SettingsSkeletonRows rows={1} />
  return (
    <>
      {projects.map((p) => (
        <SettingsRow
          key={p.id}
          label={p.name}
          description={[p.orgName, p.region].filter(Boolean).join(' · ')}
          control={
            <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => act(p.id)}>
              Use as production
            </Button>
          }
        />
      ))}
    </>
  )
}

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

function MaskingRules({
  rules,
  pending,
  onSave,
}: {
  rules: NonNullable<BuildProductionView['rules']>
  pending: boolean
  onSave: (rules: { schema: string; table: string; column: string; strategy: VerificationStrategy }[]) => Promise<boolean>
}) {
  const [all, setAll] = useState(false)
  const [edits, setEdits] = useState<Record<string, VerificationStrategy>>({})
  const key = (c: VerificationColumn) => `${c.schema}.${c.table}.${c.column}`
  const shown = useMemo(() => rules.columns.filter((c) => all || c.flagged || c.strategy !== 'keep'), [rules.columns, all])
  const save = async () => {
    const saved = await onSave(rules.columns.map((c) => ({ schema: c.schema, table: c.table, column: c.column, strategy: edits[key(c)] ?? c.strategy })))
    if (saved) setEdits({})
  }
  return (
    <>
      {shown.map((c) => (
        <SettingsSelectRow
          key={key(c)}
          label={`${c.table}.${c.column}`}
          description={c.reason || c.type}
          value={edits[key(c)] ?? c.strategy}
          options={(Object.keys(STRATEGY_LABEL) as VerificationStrategy[]).map((s) => ({ value: s, label: STRATEGY_LABEL[s] }))}
          onValueChange={(s) => {
            if (!pending) setEdits((e) => ({ ...e, [key(c)]: s }))
          }}
        />
      ))}
      <SettingsButtonRow
        label={all ? 'Every column' : 'Columns with personal data'}
        actionLabel={all ? 'Only personal columns' : 'Show all columns'}
        variant="outline"
        onAction={() => setAll((a) => !a)}
      />
      <SettingsButtonRow label="Saving rebuilds the masked copy" actionLabel="Save rules" disabled={pending || !Object.keys(edits).length} onAction={() => void save()} />
    </>
  )
}
