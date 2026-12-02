import type { LocalSession, PhoneStatus } from '@dorks/client'
import { DorksProvider, useDorksClient, useLocalAccess, usePhone, useSettings } from '@dorks/client/react'
import { Button } from '@dorks/ui/button'
import { Switch } from '@dorks/ui/switch'
import { usePending } from '../../lib/pending'
import { useCloudPlace } from '../CloudPlace'
import { SettingsButtonRow, SettingsGroup, SettingsRow, SettingsSection, SettingsSections, SettingsSelectRow, SettingsSkeleton, SettingsStatus, StatusDot, type Tone } from './kit'

// Settings › This computer: local access (docs/local-access.md): whether agents may ask to use this computer, whether every session
// may without asking (Always allow, also set from a chat's access card), the sessions allowed from a chat on this server (turning
// access off ends all of it), and the computer's link to Dorks Cloud, which carries cloud sessions' requests. All of it is this
// computer's own server's, whatever org the app shows, so the page reads the app's home server.

const MODES = [
  { value: 'ask', label: 'Ask once per session' },
  { value: 'off', label: 'Off' },
] as const

const LINK: Record<PhoneStatus['link'], { tone: Tone; label: string }> = {
  online: { tone: 'success', label: 'Connected' },
  connecting: { tone: 'running', label: 'Connecting' },
  offline: { tone: 'warning', label: 'Offline, retrying' },
  off: { tone: 'idle', label: 'Not linked yet' },
}

export function ComputerPage() {
  const place = useCloudPlace()
  const client = useDorksClient()
  return (
    <DorksProvider client={place?.home ?? client}>
      <ComputerSettings />
    </DorksProvider>
  )
}

function ComputerSettings() {
  const access = useLocalAccess()
  const settings = useSettings()
  const { actions } = useDorksClient()
  const { run, pending, error } = usePending()
  if (!access || !settings)
    return (
      <SettingsSections>
        <SettingsSkeleton rows={2} />
        <SettingsSkeleton rows={1} />
      </SettingsSections>
    )
  const always = access.enabled && !!settings.localAlwaysAllow
  return (
    <SettingsSections>
      <SettingsSection title="Local access">
        <SettingsGroup>
          <SettingsSelectRow label="Agents can ask" value={access.enabled ? 'ask' : 'off'} options={MODES} onValueChange={(v) => void run(() => actions.setLocalAccess(v === 'ask'))} />
          <SettingsRow
            label="Always allow"
            htmlFor="local-always-allow"
            control={<Switch id="local-always-allow" checked={always} disabled={pending || !access.enabled} onCheckedChange={(v) => void run(() => actions.updateSettings({ localAlwaysAllow: v }))} />}
          />
          <CloudLink />
        </SettingsGroup>
        <SettingsStatus error={error} />
      </SettingsSection>
      {access.sessions.length > 0 && (
        <SettingsSection title="Allowed sessions">
          <SettingsGroup label="allowed sessions">
            {access.sessions.map((s) => (
              <SessionRow key={s.dorkId} session={s} />
            ))}
            {access.sessions.length > 1 && (
              <SettingsButtonRow label="Every allowed session" actionLabel="Stop all" variant="outline" disabled={pending} onAction={() => void run(() => actions.revokeLocalSessions())} />
            )}
          </SettingsGroup>
        </SettingsSection>
      )}
    </SettingsSections>
  )
}

/** The link that brings cloud sessions' requests here: made when you sign in to Dorks Cloud. Left out without a relay. */
function CloudLink() {
  const phone = usePhone()
  if (!phone?.cloudUrl) return null
  const link = LINK[phone.link]
  return (
    <SettingsRow
      label="Cloud sessions"
      description={
        <span className="inline-flex items-center gap-1.5">
          <StatusDot tone={link.tone} />
          {link.label}
        </span>
      }
    />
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
        <Button size="sm" variant="outline" disabled={pending} onClick={() => void run(() => actions.revokeLocalSessions(session.dorkId))}>
          Stop
        </Button>
      }
    />
  )
}
