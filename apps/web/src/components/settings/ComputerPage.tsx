import type { LocalSession, Settings } from '@dorks/client'
import { useDorksClient, useLocalAccess } from '@dorks/client/react'
import { Button } from '@dorks/ui/button'
import { Switch } from '@dorks/ui/switch'
import { usePending } from '../../lib/pending'
import { PhoneSection } from './PhoneSection'
import { SettingsGroup, SettingsRow, SettingsSection, SettingsSections, SettingsSelectRow, SettingsSkeleton, SettingsStatus } from './kit'

// Settings › This computer: local access (docs/local-access.md): whether agents may ask to use this computer, whether every session
// may without asking (Always allow, also set from a chat's access card), and the sessions allowed from the chat (turning access off
// ends all of it); then pairing the phone with it. Only on this computer's own server: an org Dorks runs in the cloud has neither.

const MODES = [
  { value: 'ask', label: 'Ask once per session' },
  { value: 'off', label: 'Off' },
] as const

export function ComputerPage({ settings }: { settings: Settings }) {
  const access = useLocalAccess()
  const { actions } = useDorksClient()
  const { run, pending, error } = usePending()
  if (!access)
    return (
      <SettingsSections>
        <SettingsSkeleton rows={2} />
        <SettingsSkeleton rows={1} />
        <PhoneSection />
      </SettingsSections>
    )
  const always = access.enabled && !!settings.localAlwaysAllow
  return (
    <SettingsSections>
      <SettingsSection title="Local access">
        <SettingsGroup>
          <SettingsSelectRow
            label="Agents can ask"
            description="To use CLIs and files that only exist here"
            value={access.enabled ? 'ask' : 'off'}
            options={MODES}
            onValueChange={(v) => void run(() => actions.setLocalAccess(v === 'ask'))}
          />
          <SettingsRow
            label="Always allow"
            htmlFor="local-always-allow"
            description="Sessions use this computer without asking"
            control={<Switch id="local-always-allow" checked={always} disabled={pending || !access.enabled} onCheckedChange={(v) => void run(() => actions.updateSettings({ localAlwaysAllow: v }))} />}
          />
        </SettingsGroup>
        <SettingsStatus error={error} />
      </SettingsSection>
      <SettingsSection
        title="Allowed sessions"
        actions={
          access.sessions.length > 1 ? (
            <Button size="sm" variant="destructive" disabled={pending} onClick={() => void run(() => actions.revokeLocalSessions())}>
              Stop all
            </Button>
          ) : undefined
        }
      >
        <SettingsGroup label="allowed sessions">
          {access.sessions.map((s) => (
            <SessionRow key={s.dorkId} session={s} />
          ))}
          {!access.sessions.length && <SettingsRow label="No sessions allowed" description="Sessions you allow from a chat show here" />}
        </SettingsGroup>
      </SettingsSection>
      <PhoneSection />
    </SettingsSections>
  )
}

function SessionRow({ session }: { session: LocalSession }) {
  const { actions } = useDorksClient()
  const { run, pending } = usePending()
  return (
    <SettingsRow
      label={session.dorkTitle || 'A session'}
      description={`Allowed ${new Date(session.allowedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}`}
      control={
        <Button size="sm" variant="destructive" disabled={pending} onClick={() => void run(() => actions.revokeLocalSessions(session.dorkId))}>
          Stop
        </Button>
      }
    />
  )
}
