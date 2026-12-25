import { useErrorToast } from '../../lib/errorToast'
import { useState } from 'react'
import { KeyRoundIcon, ServerIcon } from '@dorks/ui/icons'
import type { Settings, SnapshotStatus } from '@dorks/client'
import { useDorksClient, useSnapshotState, useStoreValue } from '@dorks/client/react'
import { Field, FieldLabel } from '@dorks/ui/field'
import { Input } from '@dorks/ui/input'
import { toast } from 'sonner'
import { usePending } from '../../lib/pending'
import { BoatAccount } from './BoatAccount'
import { WorkerBehaviour } from './OrganizationPages'
import { StepProgress } from '../StepProgress'
import { SettingsCodeInput } from './kit/fields'
import {
  SettingsActionRow,
  SettingsAddRow,
  SettingsDialog,
  SettingsGroup,
  SettingsGroupBody,
  SettingsLoadError,
  SettingsLoadingGroup,
  SettingsLoadingRows,
  SettingsSection,
  SettingsSections,
  SettingsValueRow,
  type Tone,
} from './kit'

// Settings › Workers: worker behaviour, sandbox provider (Boat), shared environment variables, and base snapshot.

export function MachinePage({ settings }: { settings: Settings }) {
  return (
    <SettingsSections>
      <WorkerBehaviour settings={settings} />
      <BoatAccount settings={settings} />
      <Variables />
      <Snapshot settings={settings} />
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
  const { run, pending } = usePending()
  return (
    <SettingsSection title="Shared variables" description="Every worker gets these as environment variables.">
      {names.data === undefined && names.status !== 'error' ? (
        <SettingsLoadingGroup rows={2} />
      ) : (
        <SettingsGroup label="secret names">
          {names.status === 'error' && !names.data && <SettingsLoadError what="the variables" />}
          {names.data?.map((n) => (
            <SettingsActionRow
              key={n}
              icon={KeyRoundIcon}
              label={<code className="font-mono text-xs">{n}</code>}
              description="Encrypted environment variable"
              actionLabel="Remove"
              actionAriaLabel={`delete ${n}`}
              actionDisabled={pending}
              onAction={() => void run(() => actions.deleteSecret(n))}
            />
          ))}
          <SettingsAddRow label="Add a variable" onClick={() => setAdding(true)} />
        </SettingsGroup>
      )}
      <SettingsDialog
        open={adding}
        onOpenChange={setAdding}
        title="Add a shared variable"
        description="Every new worker gets it as an environment variable. Its value is never shown again."
        submitLabel="Add"
        disabled={!name.trim() || !value}
        pending={add.pending}
        onSubmit={() =>
          void add.run(async () => {
            await actions.setSecret(name.trim(), value)
            setName('')
            setValue('')
            setAdding(false)
            toast.success('Variable added')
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
function snapshotState(snap: SnapshotStatus, inUse: string | null): { value: string; tone: Tone } {
  if (snap.state === 'building') return { value: 'Building', tone: 'running' }
  if (snap.state === 'failed') return { value: 'Failed', tone: 'error' }
  if (!inUse) return { value: 'Not built', tone: 'idle' }
  if (!snap.managed) return { value: 'Custom', tone: 'connected' }
  if (snap.stale) return { value: 'Update available', tone: 'warning' }
  return { value: 'Ready', tone: 'connected' }
}

/** The one build button the snapshot's state calls for, if any. */
function snapshotAction(snap: SnapshotStatus): { label: string; force?: boolean; variant?: 'primary' | 'default' } | undefined {
  if (snap.state === 'failed') return { label: 'Retry', variant: 'primary' }
  if (!snap.managed) return { label: 'Prepare Boat', variant: 'primary' }
  if (snap.stale) return { label: 'Update snapshot', variant: 'primary' }
  if (snap.state === 'building') return undefined
  return { label: 'Rebuild', force: true, variant: 'default' }
}

/**
 * The base snapshot every session starts from: status + build action, plus an explicit ValueRow + Edit dialog for entering a custom
 * snapshot name or share code.
 */
function Snapshot({ settings }: { settings: Settings }) {
  const { actions } = useDorksClient()
  const snap = useSnapshotState()
  const { run, pending } = usePending()
  const build = (force = false) => void run(async () => void (await actions.buildSnapshot(force)))
  const stored = settings.baseSnapshotId ?? ''
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(stored)
  const saveSnap = usePending()
  const trimmed = draft.trim()
  return (
    <SettingsSection title="Base snapshot">
      <SettingsGroup label="base snapshot">
        {snap.data ? (
          <SnapshotRows snap={snap.data} inUse={settings.baseSnapshotId} pending={pending} build={build} />
        ) : snap.status === 'error' ? (
          <SettingsLoadError what="the snapshot" />
        ) : (
          <SettingsLoadingRows rows={1} />
        )}
        <SettingsValueRow
          label="Custom snapshot"
          value={stored || undefined}
          placeholder="Managed by Dorks"
          mono={!!stored}
          onEdit={() => {
            setDraft(stored)
            setEditing(true)
          }}
        />
      </SettingsGroup>
      <SettingsDialog
        open={editing}
        onOpenChange={setEditing}
        title="Custom base snapshot"
        description="Enter a snapshot name or bsh_ share code from someone you trust."
        submitLabel={saveSnap.pending ? 'Saving…' : 'Save'}
        disabled={!trimmed || trimmed === stored}
        pending={saveSnap.pending}
        onSubmit={() =>
          void saveSnap.run(async () => {
            await actions.updateSettings({ baseSnapshotId: trimmed })
            setEditing(false)
            toast.success('Snapshot updated')
          })
        }
      >
        <Field>
          <FieldLabel htmlFor="base-snapshot">Snapshot name or code</FieldLabel>
          <SettingsCodeInput id="base-snapshot" aria-label="base snapshot" value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="dorks-base-20260101" autoFocus />
        </Field>
      </SettingsDialog>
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
      <SettingsActionRow
        icon={ServerIcon}
        status={state.tone}
        statusLabel={state.value}
        label="Status"
        description={
          inUse ? (
            <span>
              {state.value} · <code data-testid="snapshot-in-use">{inUse}</code>
            </span>
          ) : (
            state.value
          )
        }
        actionLabel={action && !building ? (pending ? 'Starting…' : action.label) : undefined}
        actionVariant={action?.variant ?? 'default'}
        actionDisabled={pending || blocked}
        onAction={action && !building ? () => build(action.force) : undefined}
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
  useErrorToast(snap.state === 'failed' ? snap.error || 'The build failed' : undefined)
  const keeps = snap.snapshot && inUse === snap.snapshot ? ` Workers keep using ${snap.snapshot}.` : ''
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
          <p>Built with an older bridge. Running workers keep theirs.</p>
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
