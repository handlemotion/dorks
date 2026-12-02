import { MountedDialog } from '../MountedDialog'
import { useState } from 'react'
import { SettingsCodeInput, SettingsCodeTextarea } from '../settings/kit/fields'
import { SettingsDialogHeader } from '../settings/kit/dialog'
import type { BuildVerification, BuildView, VerificationRequest } from '@dorks/client'
import { useDorksClient } from '@dorks/client/react'
import { Button } from '@dorks/ui/button'
import { DialogClose, DialogContent, DialogFooter } from '@dorks/ui/dialog'
import { Field, FieldDescription, FieldLabel } from '@dorks/ui/field'
import { NativeSelect, NativeSelectOption } from '@dorks/ui/native-select'
import { openExternal } from '../../lib/desktop'
import { SettingsButtonRow, SettingsGroup, SettingsRow, SettingsSection } from '../settings/kit'
import { usePending } from '../../lib/pending'
import { ProductionDatabase } from './ProductionDatabase'
import { Services } from './Services'

// Services configure live testing on every build. Servers with PR comparison also expose defaults and production data.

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

export function Verification({ build }: { build: BuildView }) {
  const comparison = build.previewEnv !== undefined
  return (
    <SettingsSection title="Verification">
      {comparison ? (
        <SettingsGroup>
          <Services build={build} compact />
          <ComparisonSettings build={build} />
          <ProductionDatabase build={build} />
        </SettingsGroup>
      ) : (
        <Services build={build} />
      )}
    </SettingsSection>
  )
}

function ComparisonSettings({ build }: { build: BuildView }) {
  const [editing, setEditing] = useState(false)
  const defaults = build.previewEnv
  const plans = build.repositoryVerification?.filter(({ path }) => path).length ?? 0
  const description = plans ? `${plans} repository ${plans === 1 ? 'plan' : 'plans'}` : defaults ? (defaults.service ?? 'Build defaults') : 'Not set up'
  return (
    <>
      <SettingsButtonRow label="PR comparison" description={description} actionLabel="Configure" onAction={() => setEditing(true)} />
      {editing && <VerificationDialog build={build} onClose={() => setEditing(false)} />}
    </>
  )
}

function RepositoryPlans({ build }: { build: BuildView }) {
  const repos = build.repositoryVerification ?? []
  if (!repos.length) return null
  return (
    <SettingsGroup label="Repository plans">
      {repos.map(({ repo, branch, path }) =>
        path ? (
          <SettingsButtonRow
            key={repo}
            label={repo}
            description={branch ?? 'Default branch'}
            actionLabel="View plan"
            onAction={() => openExternal(`https://github.com/${repo}/blob/${encodeURIComponent(branch ?? 'HEAD')}/${path}`)}
          />
        ) : (
          <SettingsRow key={repo} label={repo} description="Plan unavailable" />
        ),
      )}
    </SettingsGroup>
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
    <MountedDialog onClose={onClose}>
      <DialogContent className="flex max-h-dvh flex-col">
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
          <SettingsDialogHeader title="PR comparison" description="Repository plans override build defaults." />
          <div data-slot="dialog-body" className="grid min-h-0 auto-rows-max content-start gap-4 overflow-y-auto">
            <RepositoryPlans build={build} />
            {!runnable.length && <FieldDescription>Add a service with a port to set build defaults.</FieldDescription>}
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
              <FieldDescription>One per line. Start with a path, or a method and path.</FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor="verification-migrate">Migrations</FieldLabel>
              <SettingsCodeInput id="verification-migrate" aria-label="migrate command" placeholder="npx prisma migrate deploy" value={migrations} onChange={(e) => setMigrations(e.target.value)} />
            </Field>
            {(t.envVar || t.orm || t.seed) && (
              <SettingsGroup label="Database defaults">
                {(t.envVar || t.orm) && <SettingsRow label="Database" description={[t.envVar, t.orm].filter(Boolean).join(' · ')} />}
                {t.seed && <SettingsRow label="Seed command" description={<code className="font-mono">{t.seed}</code>} />}
              </SettingsGroup>
            )}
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
            <Button type="submit" size="sm" disabled={pending || !runnable.some((s) => s.name === service) || !!parsed.error}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </MountedDialog>
  )
}
