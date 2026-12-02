import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import type { Settings } from '@dorks/client'
import { errorMessage, useDorksClient } from '@dorks/client/react'
import { Switch } from '@dorks/ui/switch'
import { usePending } from '../../lib/pending'
import { SettingsGroup, SettingsRow, SettingsSection, SettingsSections, SettingsValueRow } from './kit'

// Settings › Sessions: how the workspace's sessions behave. Dorks Cloud sets how long an idle session stays awake (shown, not
// changed here) and wakes a session on every pull request comment; Code Mode applies at once. What a session's machine holds
// (variables, base snapshot) is on Settings › Machine.

export function SessionsPage({ settings }: { settings: Settings }) {
  return (
    <SettingsSections>
      <SettingsSection title="Behaviour">
        <SettingsGroup label="behaviour">
          <SettingsValueRow label="Sleep after idle" value={`${settings.sleepMinutes} minutes`} tone="muted" />
          <SettingsRow label="Claude Code Mode" description="New Claude sessions start in Code Mode" htmlFor="code-mode" control={<CodeModeSwitch settings={settings} />} />
        </SettingsGroup>
      </SettingsSection>
    </SettingsSections>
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
