import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import type { Settings } from '@dorks/client'
import { errorMessage, useDorksClient } from '@dorks/client/react'
import { usePending } from '../../lib/pending'
import { SettingsGroup, SettingsSection, SettingsSections, SettingsToggleRow, SettingsValueRow } from './kit'

// Settings › Workers: how the workspace's workers behave.

export function SessionsPage({ settings }: { settings: Settings }) {
  return (
    <SettingsSections>
      <WorkerBehaviour settings={settings} />
    </SettingsSections>
  )
}

export function WorkerBehaviour({ settings }: { settings: Settings }) {
  const { actions } = useDorksClient()
  const stored = settings.claudeCodeMode ?? false
  const [shown, setShown] = useState<boolean | null>(null)
  const { run, pending } = usePending()
  useEffect(() => setShown(null), [stored])
  return (
    <SettingsSection title="Behaviour">
      <SettingsGroup label="behaviour">
        <SettingsValueRow label="Sleep after idle" value={`${settings.sleepMinutes} minutes`} tone="muted" />
        <SettingsToggleRow
          id="code-mode"
          label="Claude Code Mode"
          description="New Claude workers start in Code Mode"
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
      </SettingsGroup>
    </SettingsSection>
  )
}
