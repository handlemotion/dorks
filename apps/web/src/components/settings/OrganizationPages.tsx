import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import type { Settings } from '@dorks/client'
import { errorMessage, useDorksClient } from '@dorks/client/react'
import { Button } from '@dorks/ui/button'
import { Field, FieldLabel } from '@dorks/ui/field'
import { Input } from '@dorks/ui/input'
import { Switch } from '@dorks/ui/switch'
import { HERE } from '../LocationMenu'
import { OwnerAvatar } from '../RepoAvatar'
import { isFree } from '../../lib/onboarding'
import { usePending } from '../../lib/pending'
import { useSettingsWhere } from './pages'
import { SettingsGroup, SettingsAddRow, SettingsDialog, SettingsInputRow, SettingsRow, SettingsSection, SettingsSections, SettingsSelectRow, SettingsStatus, useSettingsForm } from './kit'

// Settings › Sessions: how the workspace's sessions behave (sleep, where they start, Code Mode) and who can wake one from a pull
// request. What a session's machine holds (variables, base snapshot) is on Settings › Machine. Typed values are saved from the
// bottom-right toast; switches and selects apply at once. An org Dorks runs in the cloud sets its own sleep and wakes on every
// comment, so those are left out there.

export function SessionsPage({ settings }: { settings: Settings }) {
  const free = isFree(settings)
  const cloud = useSettingsWhere() === 'cloud'
  return (
    <SettingsSections>
      <Behaviour settings={settings} free={free} cloud={cloud} />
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
