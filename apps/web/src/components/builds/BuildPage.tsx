import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import type { BuildView } from '@dorks/client'
import { useBuild, useDorksClient } from '@dorks/client/react'
import { Button } from '@dorks/ui/button'
import { SettingsEmptyState } from '../settings/kit/empty'
import { PageHeader } from '../PageHeader'
import { SettingsFormsProvider, SettingsSection } from '../settings/kit'
import { usePending } from '../../lib/pending'
import { canBuild, missingVars } from './format'
import { Page, BuildCrumb } from './shared'
import { Overview } from './Overview'
import { AgentChanges } from './AgentChanges'
import { SetupScript } from './SetupScript'
import { Repositories } from './Repositories'
import { Verification } from './Verification'
import { Variables } from './Variables'
import { MachineSize } from './MachineSize'
import { Runs } from './Runs'
import { NameAndDelete } from './NameAndDelete'
import { RunPage } from './RunPage'
import { ReviewPage } from './ReviewPage'
import { SetupDialog } from './SetupDialog'
import { PanelLoader } from '@dorks/ui/dork-loader'

export function BuildPage({ id, run, review }: { id: string; run?: string; review?: string }) {
  const build = useBuild(id)
  if (build === undefined) return <PanelLoader label="Loading build" className="h-full" />
  if (build === null)
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <PageHeader title="Builds" />
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4">
          <SettingsEmptyState figure="rebuild" title="This build no longer exists">
            <Button size="sm" variant="outline" nativeButton={false} render={<Link to="/builds" />}>
              Back to builds
            </Button>
          </SettingsEmptyState>
        </div>
      </div>
    )
  if (run) return <RunPage build={build} runId={run} />
  if (review) return <ReviewPage build={build} draftId={review} />
  return <BuildDetails build={build} />
}

function BuildDetails({ build }: { build: BuildView }) {
  const { actions } = useDorksClient()
  const { run, pending } = usePending()
  const missing = missingVars(build)
  const [settingUp, setSettingUp] = useState(false)
  return (
    // Unsaved edits (the name, the setup script) are saved from the bottom-right toast, as on settings pages.
    <SettingsFormsProvider key={build.id}>
      <div className="flex h-full min-h-0 flex-col">
        <PageHeader
          parent={<BuildCrumb />}
          title={build.name}
          actions={
            <>
              <Button size="sm" variant="outline" disabled={pending} onClick={() => setSettingUp(true)}>
                Set up with an agent
              </Button>
              <SetupDialog build={build} open={settingUp} onOpenChange={setSettingUp} />
              {build.activeRun ? (
                <Button size="sm" variant="outline" disabled={pending} onClick={() => void run(() => actions.cancelRun(build.id, build.activeRun!.id))}>
                  Cancel
                </Button>
              ) : (
                <Button size="sm" disabled={pending || !canBuild(build, missing)} onClick={() => void run(() => actions.startRun(build.id, 'image'))}>
                  {build.image ? 'Rebuild' : 'Build'}
                </Button>
              )}
            </>
          }
        />
        <Page>
          <AgentChanges build={build} />
          <Overview build={build} />
          <Repositories build={build} />
          <SetupScript build={build} />
          <Verification build={build} />
          <Variables build={build} />
          <SettingsSection title="Machine">
            <MachineSize build={build} />
          </SettingsSection>
          <Runs build={build} />
          <NameAndDelete build={build} />
        </Page>
      </div>
    </SettingsFormsProvider>
  )
}
