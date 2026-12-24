import type { PhoneStatus } from '@dorks/client'
import { DorksProvider, useDorksClient, useLocalAccess, usePhone, useSettings } from '@dorks/client/react'
import { LaptopIcon } from '@dorks/ui/icons'
import { usePending } from '../../lib/pending'
import { useCloudPlace } from '../CloudPlace'
import { SettingsGroup, SettingsLoading, SettingsRow, SettingsSection, SettingsSections, SettingsSelectRow, SettingsToggleRow, type Tone } from './kit'

// Settings › This computer: local access (docs/local-access.md) and the computer's link to Dorks Cloud.

const MODES = [
  { value: 'ask', label: 'Ask once per worker' },
  { value: 'off', label: 'Off' },
] as const

const LINK: Record<PhoneStatus['link'], { tone: Tone; label: string }> = {
  online: { tone: 'online', label: 'Connected' },
  connecting: { tone: 'running', label: 'Connecting' },
  offline: { tone: 'warning', label: 'Offline · Retrying' },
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
  const { run, pending } = usePending()
  if (!access || !settings)
    return (
      <SettingsSections>
        <SettingsLoading rows={3} />
      </SettingsSections>
    )
  const always = access.enabled && !!settings.localAlwaysAllow
  return (
    <SettingsSections>
      <SettingsSection title="Local access">
        <SettingsGroup>
          <SettingsSelectRow label="Agents can ask" value={access.enabled ? 'ask' : 'off'} options={MODES} onValueChange={(v) => void run(() => actions.setLocalAccess(v === 'ask'))} />
          <SettingsToggleRow
            id="local-always-allow"
            label="Always allow"
            description="Let workers use this computer without asking"
            checked={always}
            disabled={pending || !access.enabled}
            onCheckedChange={(v) => void run(() => actions.updateSettings({ localAlwaysAllow: v }))}
          />
          <CloudLink />
        </SettingsGroup>
      </SettingsSection>
    </SettingsSections>
  )
}

/** The link that brings cloud sessions' requests here: made when you sign in to Dorks Cloud. Left out without a relay. */
function CloudLink() {
  const phone = usePhone()
  if (!phone?.cloudUrl) return null
  const link = LINK[phone.link]
  return <SettingsRow icon={LaptopIcon} status={link.tone} statusLabel={link.label} label="Cloud workers" description={link.label} />
}
