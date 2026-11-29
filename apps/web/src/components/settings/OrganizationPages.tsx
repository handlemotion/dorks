import { useEffect, useState } from 'react'
import { SettingsCodeInput } from './kit/fields'
import { toast } from 'sonner'
import type { Settings, SnapshotStatus } from '@dorks/client'
import { errorMessage, useDorksClient, useSnapshotState, useStoreValue } from '@dorks/client/react'
import { Button } from '@dorks/ui/button'
import { Field, FieldLabel } from '@dorks/ui/field'
import { Input } from '@dorks/ui/input'
import { Switch } from '@dorks/ui/switch'
import { HERE } from '../LocationMenu'
import { OwnerAvatar } from '../RepoAvatar'
import { isFree } from '../../lib/onboarding'
import { usePending } from '../../lib/pending'
import { StepProgress } from '../StepProgress'
import { ReadOnly, useSettingsAccess } from './access'
import { useSettingsWhere } from './pages'
import {
  SettingsGroup,
  SettingsGroupBody,
  SettingsAddRow,
  SettingsDialog,
  SettingsInputRow,
  SettingsLoadError,
  SettingsRow,
  SettingsSection,
  SettingsSections,
  SettingsSelectRow,
  SettingsSkeletonGroup,
  SETTINGS_TONE,
  SettingsStatus,
  useSettingsForm,
} from './kit'

// Settings › Sessions: how the workspace's sessions behave (sleep, where they start, Code Mode), who can wake one from a pull request,
// the variables every session gets, and, where sessions run in sandboxes, the base snapshot they start from. Typed values are saved
// from the bottom-right toast; switches and selects apply at once. An org Dorks runs in the cloud sets its own sleep and wakes on every
// comment, so those are left out there.

export function SessionsPage({ settings }: { settings: Settings }) {
  const free = isFree(settings)
  const cloud = useSettingsWhere() === 'cloud'
  const { remote, admin } = useSettingsAccess()
  return (
    <SettingsSections>
      <Behaviour settings={settings} free={free} cloud={cloud} />
      <Variables />
      {!free &&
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

/** Sleep (saved from the bottom-right toast), where new sessions start and Code Mode (switches, saved at once). */
function Behaviour({ settings, free, cloud }: { settings: Settings; free: boolean; cloud: boolean }) {
  const { actions } = useDorksClient()
  const { run, pending, error } = usePending()
  const stored = String(settings.sleepMinutes)
  const [minutes, setMinutes] = useState(stored)
  const n = Number(minutes)
  const sleeps = !free && !cloud
  useSettingsForm('sleep', {
    dirty: sleeps && minutes.trim() !== stored,
    valid: minutes.trim() !== '' && Number.isFinite(n) && n > 0,
    save: () => actions.updateSettings({ sleepMinutes: n }),
    reset: () => setMinutes(stored),
  })
  const local = settings.local?.available
  return (
    <SettingsSection title="Behaviour">
      <SettingsGroup label="behaviour">
        {/* Cloud sessions sleep after this long idle; local ones stay awake until archived. */}
        {sleeps && (
          <SettingsInputRow
            id="sleep-minutes"
            label="Sleep after idle, in minutes"
            aria-label="sleep minutes"
            type="number"
            min={0.05}
            max={1440}
            step="any"
            value={minutes}
            onChange={(e) => setMinutes(e.target.value)}
          />
        )}
        {local && !free && (
          <SettingsRow
            label={`Start on ${HERE}`}
            htmlFor="default-local"
            control={
              <Switch
                id="default-local"
                checked={settings.defaultLocation === 'local'}
                disabled={pending}
                onCheckedChange={(v) => void run(() => actions.updateSettings({ defaultLocation: v ? 'local' : 'cloud' }))}
              />
            }
          />
        )}
        <SettingsRow label="Claude Code Mode" description="New Claude sessions start in Code Mode" htmlFor="code-mode" control={<CodeModeSwitch settings={settings} />} />
        {/* Who may wake a session from a pull request: an org Dorks runs in the cloud wakes on every comment, so it is left out there. */}
        {!cloud && <CommentPolicyRows settings={settings} />}
      </SettingsGroup>
      <SettingsStatus error={error} />
    </SettingsSection>
  )
}

/**
 * Code Mode, applied at once. It shows the choice as soon as it is made (the settings come back on the live stream a moment later), and
 * goes back if the server refused it.
 */
function CodeModeSwitch({ settings }: { settings: Settings }) {
  const { actions } = useDorksClient()
  const stored = settings.claudeCodeMode ?? false
  const [shown, setShown] = useState<boolean | null>(null)
  const { run, pending } = usePending()
  useEffect(() => setShown(null), [stored])
  return (
    <Switch
      id="code-mode"
      checked={shown ?? stored}
      disabled={pending}
      onCheckedChange={(v) => {
        setShown(v)
        void run(async () => {
          try {
            await actions.updateSettings({ claudeCodeMode: v })
          } catch (e) {
            setShown(null)
            toast.error(errorMessage(e))
          }
        })
      }}
    />
  )
}

const WHO = [
  { value: 'all', label: 'Anyone' },
  { value: 'allowlist', label: 'Only these logins' },
] as const

/** A GitHub login: letters, digits and single hyphens, up to 39 characters; a bot's ends in [bot]. */
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}(\[bot\])?$/

/**
 * Who may wake a session from a pull request: anyone, or only the logins listed, as rows with Remove and an add row at the end (never
 * a textarea of names). Edits are a draft saved from the toast; the agent's own comments never count.
 */
function CommentPolicyRows({ settings }: { settings: Settings }) {
  const { actions } = useDorksClient()
  const policy = settings.commentPolicy
  const stored = policy.mode === 'allowlist' ? policy.logins : []
  const [mode, setMode] = useState<'all' | 'allowlist'>(policy.mode)
  const [logins, setLogins] = useState<string[]>(stored)
  const [adding, setAdding] = useState(false)
  const [typed, setTyped] = useState('')
  useSettingsForm('comment-policy', {
    dirty: mode !== policy.mode || (mode === 'allowlist' && logins.join('\n') !== stored.join('\n')),
    valid: mode === 'all' || logins.length > 0,
    save: () => actions.updateSettings({ commentPolicy: mode === 'all' ? { mode: 'all' } : { mode: 'allowlist', logins } }),
    reset: () => (setMode(policy.mode), setLogins(stored)),
  })
  // Several at once are fine (pasted with spaces or commas); a leading @ is dropped.
  const entered = typed
    .split(/[\s,]+/)
    .map((l) => l.trim().replace(/^@/, ''))
    .filter(Boolean)
  const wrong = entered.find((l) => !LOGIN.test(l))
  const add = () => {
    const known = new Set(logins.map((l) => l.toLowerCase()))
    setLogins([...logins, ...entered.filter((l) => !known.has(l.toLowerCase()))])
    setTyped('')
    setAdding(false)
  }
  return (
    <>
      <SettingsSelectRow label="Who can wake a session from a PR" value={mode} options={WHO} onValueChange={setMode} />
      {mode === 'allowlist' && (
        <>
          {logins.map((l) => (
            <SettingsRow
              key={l}
              label={
                <span className="inline-flex items-center gap-2">
                  <OwnerAvatar owner={l.replace(/\[bot\]$/, '')} />
                  {l}
                </span>
              }
              control={
                <Button type="button" size="sm" variant="outline" aria-label={`remove ${l}`} onClick={() => setLogins(logins.filter((x) => x !== l))}>
                  Remove
                </Button>
              }
            />
          ))}
          <SettingsAddRow label="Add a GitHub login" onClick={() => setAdding(true)} />
          <SettingsDialog
            open={adding}
            onOpenChange={(o) => (setAdding(o), setTyped(''))}
            title="Add a GitHub login"
            description="Comments from this login can wake a session. Add several at once, separated by spaces."
            submitLabel="Add"
            disabled={!entered.length || !!wrong}
            error={wrong ? `${wrong} isn’t a GitHub login.` : undefined}
            onSubmit={add}
          >
            <Field>
              <FieldLabel htmlFor="allowed-login">Login</FieldLabel>
              <Input id="allowed-login" aria-label="github login" placeholder="octocat" autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} />
            </Field>
          </SettingsDialog>
        </>
      )}
    </>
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
      {snap.data ? (
        <SnapshotGroup snap={snap.data} inUse={settings.baseSnapshotId} pending={pending} build={build} />
      ) : snap.status === 'error' ? (
        <SettingsGroup>
          <SettingsLoadError what="the snapshot" />
        </SettingsGroup>
      ) : (
        <SettingsSkeletonGroup rows={1} />
      )}
      <SettingsStatus error={error} />
      <SettingsGroup label="manual snapshot">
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
    </SettingsSection>
  )
}

function SnapshotGroup({ snap, inUse, pending, build }: { snap: SnapshotStatus; inUse: string | null; pending: boolean; build: (force?: boolean) => void }) {
  const building = snap.state === 'building'
  const blocked = !snap.canBuild
  const action = snapshotAction(snap)
  const state = snapshotState(snap, inUse)
  return (
    <SettingsGroup label="base snapshot">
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
    </SettingsGroup>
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
