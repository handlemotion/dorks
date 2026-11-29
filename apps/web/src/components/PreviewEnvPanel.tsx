import type { PreviewRun } from '@dorks/shared'
import { EmptyState } from './EmptyState'
import { PreviewRail } from './PreviewRunCard'
import { PreviewScene } from './PreviewScene'
import { PreviewSteps } from './PreviewSteps'

// Chat details' Preview tab: the session's latest Preview environment run, larger than its card in the thread: the graphic, the steps,
// the error output when the run stopped, and a link to the check.

export function PreviewEnvPanel({ run }: { run?: PreviewRun }) {
  if (!run) return <EmptyState figure="stack" title="No preview runs yet" description="When the agent compares its change with the PR's base, the run shows here." />
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <PreviewRail run={run} />
      <div className="flex justify-center border-b border-surface-line py-6">
        <PreviewScene run={run} className="h-[280px] w-auto max-w-full" />
      </div>
      <PreviewSteps run={run} link={run.checkUrl} />
      {run.error && (
        <pre data-selectable className="border-t border-surface-line bg-destructive/[0.05] px-[calc(var(--card-bleed,15px)-1px)] py-2 font-mono text-xs leading-5 whitespace-pre-wrap text-destructive">
          {run.error}
        </pre>
      )}
    </div>
  )
}
