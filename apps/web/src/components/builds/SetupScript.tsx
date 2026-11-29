import { useEffect, useState } from 'react'
import type { BuildView } from '@dorks/client'
import { useDorksClient } from '@dorks/client/react'
import { SettingsScriptEditor } from '../settings/kit/fields'
import { SettingsGroup, SettingsSection, useSettingsForm } from '../settings/kit'

/** The build's setup script, saved from the bottom-right toast. */
export function SetupScript({ build }: { build: BuildView }) {
  const { actions } = useDorksClient()
  const [text, setText] = useState(build.setupScript)
  useEffect(() => setText(build.setupScript), [build.setupScript])
  useSettingsForm('setup-script', {
    dirty: text !== build.setupScript,
    save: () => actions.updateBuild(build.id, { setupScript: text }),
    reset: () => setText(build.setupScript),
  })
  return (
    <SettingsSection
      title="Setup script"
      description={
        <>
          Runs once while building, as <code>user</code> with sudo. Stops at the first failure.
        </>
      }
    >
      <SettingsGroup label="setup script form">
        <SettingsScriptEditor aria-label="setup script" placeholder="sudo apt-get install -y jq" value={text} onChange={(e) => setText(e.target.value)} />
      </SettingsGroup>
    </SettingsSection>
  )
}
