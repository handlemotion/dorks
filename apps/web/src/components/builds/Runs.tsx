import { Link } from '@tanstack/react-router'
import type { BuildView } from '@dorks/client'
import { useDorksClient, useRuns } from '@dorks/client/react'
import { Button } from '@dorks/ui/button'
import { SettingsEmptyState } from '../settings/kit/empty'
import { SettingsButtonRow, SettingsGroup, SettingsSection, SettingsStatus } from '../settings/kit'
import { usePending } from '../../lib/pending'
import { ago, runStatus, runTook, byWhom } from './format'
import { LINK_ROW, Chevron, RunIcon } from './shared'

export function Runs({ build }: { build: BuildView }) {
  const runs = useRuns(build.id)
  const { actions } = useDorksClient()
  const { run, pending, error } = usePending()
  const trySetup = () => void run(() => actions.startRun(build.id, 'trial'))
  const disabled = pending || !!build.activeRun
  return (
    <SettingsSection title="Runs">
      {runs?.length === 0 ? (
        <SettingsEmptyState figure="elevator" title="No runs yet" description="Try the setup on a fresh machine without saving an image.">
          <Button size="sm" variant="outline" disabled={disabled} onClick={trySetup}>
            Try the setup
          </Button>
        </SettingsEmptyState>
      ) : (
        <SettingsGroup label="runs">
          {runs?.map((r) => (
            <Link key={r.id} to="/builds" search={{ build: build.id, run: r.id }} className={LINK_ROW}>
              <RunIcon r={r} />
              <span className="w-12 shrink-0">{r.kind === 'image' ? 'Build' : 'Try'}</span>
              <span className="min-w-0 flex-1 truncate text-muted-foreground">
                {runStatus(r)}
                {r.finishedAt && r.startedAt ? ` · ${runTook(r)}` : ''}
              </span>
              <span className="shrink-0 text-xs text-muted-foreground">
                {byWhom(r)} · {ago(r.createdAt)}
              </span>
              <Chevron />
            </Link>
          ))}
          <SettingsButtonRow label="Run the setup on a fresh machine, without saving an image" actionLabel="Try the setup" variant="outline" disabled={disabled} onAction={trySetup} />
        </SettingsGroup>
      )}
      <SettingsStatus error={error} />
    </SettingsSection>
  )
}
