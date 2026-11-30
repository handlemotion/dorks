import type { VerificationRun } from '@dorks/shared'
import { EmptyState } from './EmptyState'
import { VerificationRail, VerificationSummary } from './VerificationCard'
import { VerificationScene } from './VerificationScene'
import { VerificationSteps } from './VerificationSteps'

// Chat details' Preview tab: the session's latest Verification run, larger than its card in the thread: the graphic, the steps,
// the error output in the step that failed, and a link to the check.

export function VerificationPanel({ run }: { run?: VerificationRun }) {
  if (!run) return <EmptyState figure="stack" title="No preview runs yet" description="When the agent compares its change with the PR's base, the run shows here." />
  if (!run.steps.length)
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        <VerificationRail run={run} />
        <VerificationSummary run={run} />
      </div>
    )
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <VerificationRail run={run} />
      <div className="flex justify-center border-b border-surface-line dark:border-foreground/10 py-6">
        <VerificationScene run={run} className="h-[280px] w-auto max-w-full" />
      </div>
      <VerificationSteps run={run} link={run.checkUrl} />
    </div>
  )
}
