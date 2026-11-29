import { useState } from 'react'
import type { Settings, SnapshotStatus } from '@dorks/client'
import { useDorksClient, useSnapshotState, useStoreValue } from '@dorks/client/react'
import { Button } from '@dorks/ui/button'
import { Field, FieldLabel } from '@dorks/ui/field'
import { Input } from '@dorks/ui/input'
import { isFree } from '../../lib/onboarding'
import { usePending } from '../../lib/pending'
import { StepProgress } from '../StepProgress'
import { ReadOnly, useSettingsAccess } from './access'
import { SettingsCodeInput } from './kit/fields'
import {
  SettingsAddRow,
  SettingsDialog,
  SettingsGroup,
  SettingsGroupBody,
  SettingsInputRow,
  SettingsLoadError,
  SettingsRow,
  SettingsSection,
  SettingsSections,
  SettingsSkeletonGroup,
  SettingsSkeletonRows,
  SETTINGS_TONE,
  SettingsStatus,
  useSettingsForm,
} from './kit'

// Settings › Machine: what the machine every session runs on holds: the variables it gets and, where sessions run in sandboxes, the
// base snapshot it starts from. How sessions behave is on Settings › Sessions.

export function MachinePage({ settings }: { settings: Settings }) {
  const { remote, admin } = useSettingsAccess()
  return (
    <SettingsSections>
      <Variables />
      {!isFree(settings) &&
        // The snapshot build is shown, never started, from another computer.
        (remote ? (
          <ReadOnly server={remote} admin={admin}>
            <Snapshot settings={settings} />
          </ReadOnly>
        ) : (
          <Snapshot settings={settings} />
        ))}
    </SettingsSections>
  )
}

/** The variables every session gets: their names (values never come back), removed one by one, and Add for a new one. */
function Variables() {
  const client = useDorksClient()
  const { actions } = client
  const names = useStoreValue(client.secretNames())
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState('')
  const [value, setValue] = useState('')
  const add = usePending()
  const { run, pending, error } = usePending()
  return (
    <SettingsSection title="Shared variables" description="Every session gets these as environment variables.">
      {names.data === undefined && names.status !== 'error' ? (
        <SettingsSkeletonGroup rows={2} />
      ) : (
        <SettingsGroup label="secret names">
          {names.status === 'error' && !names.data && <SettingsLoadError what="the variables" />}
          {names.data?.map((n) => (
            <SettingsRow
              key={n}
              label={<code className="font-mono text-xs">{n}</code>}
              control={
                <Button type="button" variant="outline" size="sm" aria-label={`delete ${n}`} disabled={pending} onClick={() => void run(() => actions.deleteSecret(n))}>
                  Remove
                </Button>
              }
            />
          ))}
          <SettingsAddRow label="Add a variable" onClick={() => setAdding(true)} />
        </SettingsGroup>
      )}
      <SettingsStatus error={error} />
      <SettingsDialog
        open={adding}
        onOpenChange={(o) => (setAdding(o), add.setError(''))}
        title="Add a shared variable"
        description="Every new session gets it as an environment variable. Its value is never shown again."
        submitLabel="Add"
        disabled={!name.trim() || !value}
        pending={add.pending}
        error={add.error}
        onSubmit={() =>
          void add.run(async () => {
            await actions.setSecret(name.trim(), value)
            setName('')
            setValue('')
            setAdding(false)
          })
        }
      >
        <Field>
          <FieldLabel htmlFor="secret-name">Name</FieldLabel>
          <SettingsCodeInput id="secret-name" aria-label="secret name" placeholder="NAME_IN_CAPS" autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field>
          <FieldLabel htmlFor="secret-value">Value</FieldLabel>
          <Input id="secret-value" aria-label="secret value" type="password" autoComplete="off" value={value} onChange={(e) => setValue(e.target.value)} />
        </Field>
      </SettingsDialog>
    </SettingsSection>
  )
}

/** What the snapshot in use is: building, failed, ready, out of date or entered by hand. */
function snapshotState(snap: SnapshotStatus, inUse: string | null): { value: string; tone: 'default' | 'muted' | 'danger' | 'success' } {
  if (snap.state === 'building') return { value: 'Building', tone: 'muted' }
  if (snap.state === 'failed') return { value: 'Failed', tone: 'danger' }
  if (!inUse) return { value: 'Not built', tone: 'muted' }
  if (!snap.managed) return { value: 'Entered by hand', tone: 'default' }
  if (snap.stale) return { value: 'Update available', tone: 'default' }
  return { value: 'Ready', tone: 'success' }
}

/** The one build button the snapshot's state calls for, if any. */
function snapshotAction(snap: SnapshotStatus): { label: string; force?: boolean; variant?: 'outline' } | undefined {
  if (snap.state === 'failed') return { label: 'Retry' }
  if (!snap.managed) return { label: 'Prepare Boat' }
  if (snap.stale) return { label: 'Update snapshot' }
  if (snap.state === 'building') return undefined
  return { label: 'Rebuild', force: true, variant: 'outline' }
}

/**
 * The base snapshot every session starts from. "Prepare Boat" builds it in the workspace's Boat account with one click and follows
 * the build step by step (the server pushes each step over the live stream); one built some other way is entered by name below.
 */
function Snapshot({ settings }: { settings: Settings }) {
  const { actions } = useDorksClient()
  const snap = useSnapshotState()
  const { run, pending, error } = usePending()
  const build = (force = false) => void run(async () => void (await actions.buildSnapshot(force)))
  // A snapshot built some other way, entered by name or share code: only from people you trust, it runs with your tokens.
  const stored = settings.baseSnapshotId ?? ''
  const [manual, setManual] = useState(stored)
  useSettingsForm('base-snapshot', {
    dirty: manual.trim() !== stored,
    valid: !!manual.trim(),
    save: () => actions.updateSettings({ baseSnapshotId: manual.trim() }),
    reset: () => setManual(stored),
  })
  return (
    <SettingsSection title="Base snapshot">
      <SettingsGroup label="base snapshot">
        {snap.data ? (
          <SnapshotRows snap={snap.data} inUse={settings.baseSnapshotId} pending={pending} build={build} />
        ) : snap.status === 'error' ? (
          <SettingsLoadError what="the snapshot" />
        ) : (
          <SettingsSkeletonRows rows={1} />
        )}
        <SettingsInputRow
          id="base-snapshot"
          label="Your own snapshot"
          description="A name or bsh_ share code"
          aria-label="base snapshot"
          value={manual}
          onChange={(e) => setManual(e.target.value)}
          placeholder="dorks-base-20260101"
        />
      </SettingsGroup>
      <SettingsStatus error={error} />
    </SettingsSection>
  )
}

/** The snapshot's state with the build it calls for, then the build's progress or what needs saying about it. */
function SnapshotRows({ snap, inUse, pending, build }: { snap: SnapshotStatus; inUse: string | null; pending: boolean; build: (force?: boolean) => void }) {
  const building = snap.state === 'building'
  const blocked = !snap.canBuild
  const action = snapshotAction(snap)
  const state = snapshotState(snap, inUse)
  return (
    <>
      <SettingsRow
        label="Status"
        description={inUse ? <code data-testid="snapshot-in-use">{inUse}</code> : undefined}
        control={
          <>
            <span className={`text-sm ${SETTINGS_TONE[state.tone]}`}>{state.value}</span>
            {action && !building && (
              <Button type="button" size="sm" variant={action.variant} disabled={pending || blocked} onClick={() => build(action.force)}>
                {pending ? 'Starting…' : action.label}
              </Button>
            )}
          </>
        }
      />
      {building && (
        <SettingsGroupBody role="status" aria-label="snapshot build progress" data-testid="snapshot-progress">
          <p className="text-foreground">
            Step {snap.stepIndex + 1} of {snap.stepCount}: {snap.message}
          </p>
          <StepProgress step={snap.stepIndex + 1} of={snap.stepCount} label="build progress" />
        </SettingsGroupBody>
      )}
      {!building && <SnapshotNotes snap={snap} inUse={inUse} />}
      {blocked && snap.cannotBuildReason && (
        <SettingsGroupBody role="status">
          <p>{snap.cannotBuildReason}</p>
        </SettingsGroupBody>
      )}
    </>
  )
}

/** What the snapshot in use needs said, when no build is running: why it failed, that it is out of date, or that it was entered by hand. */
function SnapshotNotes({ snap, inUse }: { snap: SnapshotStatus; inUse: string | null }) {
  const keeps = snap.snapshot && inUse === snap.snapshot ? ` Sessions keep using ${snap.snapshot}.` : ''
  return (
    <>
      {snap.state === 'failed' && (
        <SettingsGroupBody role="alert" data-testid="snapshot-error" className="text-destructive">
          <p>
            The build failed: {snap.error}
            {/[.!?]$/.test(snap.error ?? '') ? '' : '.'}
            {keeps}
          </p>
        </SettingsGroupBody>
      )}
      {snap.managed && snap.stale && (
        <SettingsGroupBody role="status" data-testid="snapshot-stale">
          <p>Built with an older bridge. Running sessions keep theirs.</p>
        </SettingsGroupBody>
      )}
      {inUse && !snap.managed && (
        <SettingsGroupBody role="status">
          <p>Entered by hand.</p>
        </SettingsGroupBody>
      )}
    </>
  )
}
