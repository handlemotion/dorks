import { useState } from 'react'
import type { Settings, SnapshotStatus } from '@dorks/client'
import { useDorksClient, useSnapshotState, useStoreValue } from '@dorks/client/react'
import { Button } from '@dorks/ui/button'
import { Input } from '@dorks/ui/input'
import { Switch } from '@dorks/ui/switch'
import { Textarea } from '@dorks/ui/textarea'
import { HERE } from '../LocationMenu'
import { isFree } from '../../lib/onboarding'
import { usePending } from '../../lib/pending'
import { StepProgress } from '../StepProgress'
import { ReadOnly, useSettingsAccess } from './access'
import {
  SettingsGroup,
  SettingsGroupBody,
  SettingsGroupFooter,
  SettingsInputRow,
  SettingsLoadError,
  SettingsRow,
  SettingsSection,
  SettingsSections,
  SettingsSelectRow,
  SettingsSkeletonGroup,
  SETTINGS_TONE,
  SettingsStatus,
} from './kit'

// Settings › Sessions: how the workspace's sessions behave (sleep, where they start, Code Mode), who can wake one from a pull request,
// the variables every session gets, and, where sessions run in sandboxes, the base snapshot they start from.

export function SessionsPage({ settings }: { settings: Settings }) {
  const free = isFree(settings)
  const { remote, admin } = useSettingsAccess()
  return (
    <SettingsSections>
      <Behaviour settings={settings} free={free} />
      <CommentPolicySection settings={settings} />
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

function Behaviour({ settings, free }: { settings: Settings; free: boolean }) {
  const { actions } = useDorksClient()
  const { run, pending, error } = usePending()
  const local = settings.local?.available
  return (
    <SettingsSection title="Behaviour">
      <SettingsGroup label="behaviour">
        {!free && <Sleep current={settings.sleepMinutes} />}
        {local && !free && (
          <SettingsRow
            label={`Start on ${HERE}`}
            htmlFor="default-local"
            description="Each session can still switch to Cloud"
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
        <SettingsRow
          label="Claude Code Mode"
          htmlFor="code-mode"
          description="Several tool calls in one step, for new sessions"
          control={<Switch id="code-mode" checked={settings.claudeCodeMode ?? true} disabled={pending} onCheckedChange={(v) => void run(() => actions.updateSettings({ claudeCodeMode: v }))} />}
        />
      </SettingsGroup>
      <SettingsStatus error={error} />
    </SettingsSection>
  )
}

/** Cloud sessions sleep after this long idle; local ones stay awake until archived. Saved with its own button. */
function Sleep({ current }: { current: number }) {
  const { actions } = useDorksClient()
  const [minutes, setMinutes] = useState(String(current))
  const [saved, setSaved] = useState(false)
  const { run, pending, error } = usePending()
  const n = Number(minutes)
  const dirty = minutes.trim() !== String(current)
  return (
    <form
      aria-label="sleep after idle"
      onSubmit={(e) => {
        e.preventDefault()
        setSaved(false)
        void run(async () => {
          await actions.updateSettings({ sleepMinutes: n })
          setSaved(true)
        })
      }}
    >
      <SettingsRow
        label="Sleep after idle"
        htmlFor="sleep-minutes"
        description={error ? <span className={SETTINGS_TONE.danger}>{error}</span> : saved && !dirty ? 'Saved' : 'Cloud sessions only'}
        control={
          <>
            <div className="flex items-center gap-2">
              <Input id="sleep-minutes" aria-label="sleep minutes" className="h-8 w-20" type="number" min={0.05} max={1440} step="any" value={minutes} onChange={(e) => setMinutes(e.target.value)} />
              <span className="text-sm text-muted-foreground">min</span>
            </div>
            <Button type="submit" size="sm" variant="outline" disabled={pending || !dirty || !Number.isFinite(n) || minutes.trim() === ''}>
              Save
            </Button>
          </>
        }
      />
    </form>
  )
}

const WHO = [
  { value: 'all', label: 'Anyone' },
  { value: 'allowlist', label: 'Only these logins' },
] as const

function CommentPolicySection({ settings }: { settings: Settings }) {
  const { actions } = useDorksClient()
  const policy = settings.commentPolicy
  const [mode, setMode] = useState<'all' | 'allowlist'>(policy.mode)
  const [logins, setLogins] = useState(policy.mode === 'allowlist' ? policy.logins.join('\n') : '')
  const [saved, setSaved] = useState(false)
  const { run, pending, error } = usePending()
  const list = logins
    .split(/[\s,]+/)
    .map((l) => l.trim())
    .filter(Boolean)
  return (
    <SettingsSection title="Pull request comments">
      <SettingsGroup
        label="comment policy"
        onSubmit={() => {
          setSaved(false)
          void run(async () => {
            await actions.updateSettings({ commentPolicy: mode === 'all' ? { mode: 'all' } : { mode: 'allowlist', logins: list } })
            setSaved(true)
          })
        }}
      >
        <SettingsSelectRow label="Who can wake a session" description="By commenting on its pull request" value={mode} options={WHO} onValueChange={setMode} />
        {mode === 'allowlist' && (
          <SettingsGroupBody>
            <label htmlFor="allowed-logins">GitHub logins, one per line</label>
            <Textarea id="allowed-logins" aria-label="allowed logins" rows={3} value={logins} onChange={(e) => setLogins(e.target.value)} className="text-foreground" />
          </SettingsGroupBody>
        )}
        <SettingsGroupFooter
          action={
            <Button type="submit" size="sm" variant="outline" disabled={pending || (mode === 'allowlist' && list.length === 0)}>
              {pending ? 'Saving…' : 'Save'}
            </Button>
          }
        >
          The agent's own comments never count.
        </SettingsGroupFooter>
      </SettingsGroup>
      <SettingsStatus saved={saved} error={error} />
    </SettingsSection>
  )
}

/** The variables every session gets: their names (values never come back), removed one by one, and a form to add one. */
function Variables() {
  const client = useDorksClient()
  const { actions } = client
  const names = useStoreValue(client.secretNames())
  const [name, setName] = useState('')
  const [value, setValue] = useState('')
  const { run, pending, error } = usePending()
  return (
    <SettingsSection title="Shared variables">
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
                <Button type="button" variant="destructive" size="sm" aria-label={`delete ${n}`} disabled={pending} onClick={() => void run(() => actions.deleteSecret(n))}>
                  Remove
                </Button>
              }
            />
          ))}
          {names.data?.length === 0 && <SettingsRow label="No variables yet" description="Every session gets the ones added here" />}
        </SettingsGroup>
      )}
      <SettingsGroup
        label="add a variable"
        onSubmit={() =>
          void run(async () => {
            await actions.setSecret(name.trim(), value)
            setName('')
            setValue('')
          })
        }
      >
        <SettingsInputRow id="secret-name" label="Name" aria-label="secret name" placeholder="NAME_IN_CAPS" value={name} onChange={(e) => setName(e.target.value)} inputClassName="font-mono" />
        <SettingsInputRow
          id="secret-value"
          label="Value"
          aria-label="secret value"
          type="password"
          autoComplete="off"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          trailing={
            <Button type="submit" size="sm" variant="outline" disabled={pending || !name.trim() || !value}>
              Add
            </Button>
          }
        />
      </SettingsGroup>
      <SettingsStatus error={error} />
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
      <ManualSnapshot settings={settings} />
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

/** A snapshot built some other way, entered by name or share code. */
function ManualSnapshot({ settings }: { settings: Settings }) {
  const { actions } = useDorksClient()
  const [manual, setManual] = useState(settings.baseSnapshotId ?? '')
  const [saved, setSaved] = useState(false)
  const { run, pending, error } = usePending()
  return (
    <>
      <SettingsGroup
        label="manual snapshot"
        onSubmit={() => {
          setSaved(false)
          void run(async () => {
            await actions.updateSettings({ baseSnapshotId: manual.trim() })
            setSaved(true)
          })
        }}
      >
        <SettingsInputRow
          id="base-snapshot"
          label="Your own snapshot"
          description="A name or bsh_ share code, only from people you trust"
          aria-label="base snapshot"
          value={manual}
          onChange={(e) => setManual(e.target.value)}
          placeholder="dorks-base-20260101"
          trailing={
            <Button type="submit" size="sm" variant="outline" disabled={pending || !manual.trim() || manual.trim() === settings.baseSnapshotId}>
              {pending ? 'Saving…' : 'Use'}
            </Button>
          }
        />
      </SettingsGroup>
      <SettingsStatus saved={saved} error={error} />
    </>
  )
}
