import { useState } from 'react'
import { SettingsCodeInput, SettingsCodeTextarea } from '../settings/kit/fields'
import { SettingsDialogHeader } from '../settings/kit/dialog'
import { CopyIcon } from 'lucide-react'
import type { BuildVerification, BuildView, VerificationRequest } from '@dorks/client'
import { useDorksClient } from '@dorks/client/react'
import { Button } from '@dorks/ui/button'
import { Dialog, DialogClose, DialogContent, DialogFooter } from '@dorks/ui/dialog'
import { Field, FieldDescription, FieldLabel } from '@dorks/ui/field'
import { NativeSelect, NativeSelectOption } from '@dorks/ui/native-select'
import { EmptyState } from '../EmptyState'
import { openExternal } from '../../lib/desktop'
import { SettingsButtonRow, SettingsGroup, SettingsRow, SettingsSection } from '../settings/kit'
import { usePending } from '../../lib/pending'
import { ROW, RowText } from './shared'
import { Masking, ProductionDatabase, useBuildProduction } from './ProductionDatabase'

// The build's Verification (docs/services.md, "Verification"): which service verification_run starts for a PR's base and head, the requests it
// replays, and the app's database variable, then the build's production database (ProductionDatabase.tsx) and its masking rules.
// Shown only by servers that have one (dorks-cloud): this Mac's server sends no `verification`.

/** One request per line: the path, then optionally the route it is counted under and its weight, e.g. "/items/7 /items/:id 3". */
export const loadText = (load: VerificationRequest[] = []) =>
  load.map((r) => [r.method && r.method !== 'GET' ? r.method : null, r.path, r.route ?? null, r.weight && r.weight !== 1 ? String(r.weight) : null].filter(Boolean).join(' ')).join('\n')

const METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'])

export function parseLoad(text: string): { load: VerificationRequest[]; error: string | null } {
  const load: VerificationRequest[] = []
  for (const [i, raw] of text.split('\n').entries()) {
    const words = raw.trim().split(/\s+/).filter(Boolean)
    if (!words.length) continue
    const method = METHODS.has(words[0]!.toUpperCase()) ? (words.shift()!.toUpperCase() as VerificationRequest['method']) : undefined
    const [path, ...rest] = words
    if (!path?.startsWith('/')) return { load, error: `Line ${i + 1}: start with the path, like /api/items` }
    const weight = rest.length && /^\d+(\.\d+)?$/.test(rest.at(-1)!) ? Number(rest.pop()) : undefined
    const route = rest[0]
    if (rest.length > 1 || (route && !route.startsWith('/'))) return { load, error: `Line ${i + 1}: a path, then optionally its route (/items/:id) and a weight` }
    load.push({ path, ...(method && method !== 'GET' ? { method } : {}), ...(route ? { route } : {}), ...(weight ? { weight } : {}) })
  }
  return { load, error: null }
}

function summary(t: BuildVerification) {
  return [t.ready ? `ready at ${t.ready}` : null, t.load?.length ? `${t.load.length} request${t.load.length === 1 ? '' : 's'}` : 'no requests yet'].filter(Boolean).join(' · ')
}

export function Verification({ build }: { build: BuildView }) {
  const [editing, setEditing] = useState(false)
  const verification = build.previewEnv
  const production = useBuildProduction(build.id, verification !== undefined)
  if (verification === undefined) return null
  const runnable = build.services.filter((s) => s.port)
  const repositories = build.repositoryVerification ?? []
  return (
    <>
      <SettingsSection title="Verification" description="Agents compare their change with the PR’s base and post a check. Repository plans override the build defaults for the fields they set.">
        {!verification && repositories.length === 0 ? (
          <EmptyState
            figure="plug"
            title="No build defaults"
            description={runnable.length ? 'Choose a default service and requests for repositories on this build.' : 'Add a service with a port to set build defaults.'}
          >
            {runnable.length > 0 && (
              <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
                Set up defaults
              </Button>
            )}
          </EmptyState>
        ) : (
          <SettingsGroup label="verification">
            {repositories.map(({ repo, branch, path }) => {
              const description = `${repo} · ${branch ?? 'Default branch'}`
              return path ? (
                <SettingsButtonRow
                  key={repo}
                  label={<code className="font-mono text-xs">{path}</code>}
                  description={description}
                  actionLabel="View file"
                  onAction={() => openExternal(`https://github.com/${repo}/blob/${encodeURIComponent(branch ?? 'HEAD')}/${path}`)}
                />
              ) : (
                <SettingsRow key={repo} label="Could not check for a repository plan" description={description} />
              )
            })}
            {verification && <BuildDefaultsRows verification={verification} />}
            {verification || runnable.length ? (
              <SettingsButtonRow label="Build defaults" actionLabel={verification ? 'Edit' : 'Set up'} variant="outline" onAction={() => setEditing(true)} />
            ) : (
              <SettingsRow label="Build defaults" description="Add a service with a port to set build defaults." />
            )}
          </SettingsGroup>
        )}
        <ProductionDatabase build={build} production={production} />
        {editing && <VerificationDialog build={build} onClose={() => setEditing(false)} />}
      </SettingsSection>
      <Masking buildId={build.id} production={production} />
    </>
  )
}

function BuildDefaultsRows({ verification }: { verification: BuildVerification }) {
  return (
    <>
      {verification.service && (
        <div className={ROW}>
          <CopyIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <RowText title={<span className="font-mono text-xs">{verification.service}</span>} description={summary(verification)} />
        </div>
      )}
      {(verification.load ?? []).map((r) => (
        <div key={`${r.method ?? 'GET'} ${r.path}`} className={ROW}>
          <code className="min-w-0 flex-1 truncate font-mono text-xs">
            {r.method && r.method !== 'GET' ? `${r.method} ` : ''}
            {r.path}
          </code>
          {r.route && <span className="truncate font-mono text-xs text-muted-foreground">{r.route}</span>}
          {r.weight && r.weight !== 1 && <span className="text-xs text-muted-foreground">×{r.weight}</span>}
        </div>
      ))}
      {(verification.envVar || verification.migrations || verification.seed) && (
        <div className={ROW}>
          <RowText
            title={verification.envVar ? <span className="font-mono text-xs">{verification.envVar}</span> : 'Database'}
            description={
              [verification.orm, verification.migrations ? `migrate: ${verification.migrations}` : null, verification.seed ? `seed: ${verification.seed}` : null].filter(Boolean).join(' · ') ||
              'A branch of scrubbed production per session'
            }
          />
        </div>
      )}
    </>
  )
}

function VerificationDialog({ build, onClose }: { build: BuildView; onClose: () => void }) {
  const { actions } = useDorksClient()
  const runnable = build.services.filter((s) => s.port)
  const t = build.previewEnv ?? {}
  const [service, setService] = useState(t.service ?? runnable[0]?.name ?? '')
  const [ready, setReady] = useState(t.ready ?? '')
  const [load, setLoad] = useState(loadText(t.load))
  const [migrations, setMigrations] = useState(t.migrations ?? '')
  const { run, pending, error } = usePending()
  const parsed = parseLoad(load)
  const save = (next: BuildVerification | null) =>
    run(async () => {
      await actions.updateBuild(build.id, { previewEnv: next })
      onClose()
    })
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <form
          className="contents"
          onSubmit={(e) => {
            e.preventDefault()
            if (parsed.error) return
            // Fields this dialog does not show (the database variable, the ORM, the seed, rounds) keep their value.
            const { service: _s, ready: _r, load: _l, migrations: _m, ...rest } = t
            void save({
              ...rest,
              service,
              ...(ready.trim() ? { ready: ready.trim() } : {}),
              ...(parsed.load.length ? { load: parsed.load } : {}),
              ...(migrations.trim() ? { migrations: migrations.trim() } : {}),
            })
          }}
        >
          <SettingsDialogHeader title="Verification defaults" description="Repository plans take precedence for the fields they set." />
          <div data-slot="dialog-body" className="flex flex-col gap-4">
            <div className="flex gap-3">
              <Field className="flex-1">
                <FieldLabel htmlFor="verification-service">Service</FieldLabel>
                <NativeSelect id="verification-service" value={service} onChange={(e) => setService(e.target.value)}>
                  {runnable.map((s) => (
                    <NativeSelectOption key={s.name} value={s.name}>
                      {s.name} (port {s.port})
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </Field>
              <Field className="w-40">
                <FieldLabel htmlFor="verification-ready">Ready at</FieldLabel>
                <SettingsCodeInput id="verification-ready" aria-label="ready path" placeholder="/health" value={ready} onChange={(e) => setReady(e.target.value)} />
              </Field>
            </div>
            <Field>
              <FieldLabel htmlFor="verification-load">Requests</FieldLabel>
              <SettingsCodeTextarea
                id="verification-load"
                aria-label="requests"
                rows={5}
                placeholder={'/api/items\n/api/items/7 /api/items/:id 3'}
                value={load}
                onChange={(e) => setLoad(e.target.value)}
              />
              <FieldDescription>
                One per line: the path, then optionally the route it counts as and a weight. GET unless the line starts with a method; writes are sent only when Settings › Verification allows them.
              </FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor="verification-migrate">Migrations</FieldLabel>
              <SettingsCodeInput id="verification-migrate" aria-label="migrate command" placeholder="npx prisma migrate deploy" value={migrations} onChange={(e) => setMigrations(e.target.value)} />
              <FieldDescription>Run on each half's own copy of the data before its requests.</FieldDescription>
            </Field>
            {(parsed.error || error) && (
              <p role="alert" className="text-xs text-destructive">
                {parsed.error ?? error}
              </p>
            )}
          </div>
          <DialogFooter>
            {build.previewEnv && (
              <Button type="button" variant="destructive" size="sm" className="me-auto" disabled={pending} onClick={() => void save(null)}>
                Remove
              </Button>
            )}
            <DialogClose render={<Button type="button" variant="outline" size="sm" />}>Cancel</DialogClose>
            <Button type="submit" size="sm" disabled={pending || !service || !!parsed.error}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
