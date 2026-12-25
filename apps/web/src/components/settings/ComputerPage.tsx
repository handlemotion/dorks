import type { PhoneStatus } from '@dorks/client'
import { DorksProvider, useDorksClient, useLocalAccess, usePhone, useSettings } from '@dorks/client/react'
import { LaptopIcon } from '@dorks/ui/icons'
import { usePending } from '../../lib/pending'
import { useCloudPlace } from '../CloudPlace'
import { SettingsGroup, SettingsLoadingGroup, SettingsRow, SettingsSection, SettingsSections, SettingsSelectRow, type Tone } from './kit'

// Local access (docs/local-access.md) and this computer's link to Dorks Cloud: one 3-way policy selector instead of a select + dependent toggle.

const MODES = [
  { value: 'off', label: 'Off' },
  { value: 'ask', label: 'Ask once per worker' },
  { value: 'always', label: 'Always allow' },
] as const

type AccessMode = (typeof MODES)[number]['value']

const LINK: Record<PhoneStatus['link'], { tone: Tone; label: string }> = {
  online: { tone: 'online', label: 'Connected' },
  connecting: { tone: 'running', label: 'Connecting' },
  offline: { tone: 'warning', label: 'Offline · Retrying' },
  off: { tone: 'idle', label: 'Not linked yet' },
}

export function ComputerPage() {
  return (
    <SettingsSections>
      <LocalAccessSection />
    </SettingsSections>
  )
}

/** This computer's local access section, rendered inside General on desktop. */
export function LocalAccessSection() {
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
  if (!access || !settings) {
    return (
      <SettingsSection title="This computer">
        <SettingsLoadingGroup rows={2} />
      </SettingsSection>
    )
  }
  const mode: AccessMode = !access.enabled ? 'off' : settings.localAlwaysAllow ? 'always' : 'ask'
  const setMode = (next: string) =>
    void run(async () => {
      if (next === 'off') {
        await actions.setLocalAccess(false)
        if (settings.localAlwaysAllow) await actions.updateSettings({ localAlwaysAllow: false })
      } else if (next === 'ask') {
        if (!access.enabled) await actions.setLocalAccess(true)
        if (settings.localAlwaysAllow) await actions.updateSettings({ localAlwaysAllow: false })
      } else if (next === 'always') {
        if (!access.enabled) await actions.setLocalAccess(true)
        if (!settings.localAlwaysAllow) await actions.updateSettings({ localAlwaysAllow: true })
      }
    })
  return (
    <SettingsSection title="This computer" /* settings-kit: allow: holds local access policy and, when linked, cloud relay status */>
      <SettingsGroup label="this computer">
        <SettingsSelectRow label="Local access" description="When workers can run commands or read files on this Mac" value={mode} options={MODES} disabled={pending} onValueChange={setMode} />
        <CloudLink />
      </SettingsGroup>
    </SettingsSection>
  )
}

/** The link that brings cloud sessions' requests here: made when you sign in to Dorks Cloud. Left out without a relay. */
function CloudLink() {
  const phone = usePhone()
  if (!phone?.cloudUrl) return null
  const link = LINK[phone.link]
  return <SettingsRow icon={LaptopIcon} status={link.tone} statusLabel={link.label} label="Cloud workers" description={link.label} />
}
