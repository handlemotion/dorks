import { PanelLeftIcon } from 'lucide-react'
import { cn } from '@dorks/ui/cn'
import { useSyncExternalStore } from 'react'
import type { Block, VerificationRun } from '@dorks/shared'
import { workedFor } from '../lib/duration'
import { CARD_BLEED, useNow } from './ShipCard'
import { VerificationScene } from './VerificationScene'
import { VerificationSteps } from './VerificationSteps'
import { Tip } from './Tip'

// A Verification A/B run in the thread (docs/services.md, "Verification"): a card the size of the shipping card. Its rail
// says how the run stands, what it compares and for how long, and opens the run in Chat details; under it, the graphic on the left and
// the steps as rows on the right. The panel's Preview tab shows the same run larger, with the error output when there is one.

type VerificationBlock = Extract<Block, { kind: 'verificationRun' }>

/** The thread asked Chat details to show the Preview tab: bumped per ask, so a panel that mounts later (it was hidden) acts on it. */
let ask: { n: number; runId: string | null } = { n: 0, runId: null }
const listeners = new Set<() => void>()
/** Asks for the Preview tab showing run `runId` (an older run's card shows that run, not the latest). */
export function requestVerificationRun(runId: string) {
  ask = { n: ask.n + 1, runId }
  for (const l of listeners) l()
}
export const useVerificationRunRequest = () =>
  useSyncExternalStore(
    (l) => (listeners.add(l), () => void listeners.delete(l)),
    () => ask,
    () => ask,
  )

const short = (sha: string) => sha.slice(0, 7)

export function runState(run: VerificationRun) {
  if (run.status === 'failed') return { label: 'Could not verify', className: 'text-destructive' }
  if (run.status === 'running' || !run.verdict) return { label: 'Verifying', className: 'text-foreground' }
  if (run.verdict === 'success') return { label: 'Verified, no regressions', className: 'text-emerald-700 dark:text-emerald-400' }
  if (run.verdict === 'failure') return { label: 'Found a regression', className: 'text-destructive' }
  return { label: 'Inconclusive', className: 'text-muted-foreground' }
}

/** The run's rail: how it stands, what it compares, how long; `action` at its right end. `framed`: inside the red error frame. */
export function VerificationRail({ run, action, framed }: { run: VerificationRun; action?: React.ReactNode; framed?: boolean }) {
  const now = useNow(run.status === 'running')
  const took = workedFor((run.finishedAt ?? now) - run.startedAt)
  const s = runState(run)
  return (
    <div
      className={cn(
        'flex h-9 min-w-0 shrink-0 items-center gap-1.5 text-sm tabular-nums @max-md/thread-card:grid @max-md/thread-card:h-auto @max-md/thread-card:grid-cols-[minmax(0,1fr)_auto] @max-md/thread-card:gap-y-0.5 @max-md/thread-card:py-2',
        framed ? 'bg-surface px-[calc(var(--card-bleed,15px)-5px)]' : 'border-b border-surface-line last:border-b-0 dark:border-foreground/10 px-[calc(var(--card-bleed,15px)-1px)]',
      )}
    >
      <span className={cn(s.className, '@max-md/thread-card:col-start-1 @max-md/thread-card:row-start-1')}>{s.label}</span>
      <span className="min-w-0 truncate text-muted-foreground @max-md/thread-card:col-start-1 @max-md/thread-card:row-start-2 @max-md/thread-card:whitespace-normal @max-md/thread-card:text-xs">
        {short(run.baseSha)} → {run.draft ? 'uncommitted' : short(run.headSha)}
        {took ? ' · ' + took : ''}
      </span>
      {action && <span className="ml-auto flex shrink-0 items-center @max-md/thread-card:col-start-2 @max-md/thread-card:row-span-2 @max-md/thread-card:row-start-1">{action}</span>}
    </div>
  )
}

export function VerificationCard({ block }: { block: VerificationBlock }) {
  const { run } = block
  const s = runState(run)
  const open = (
    <Tip label="Open in the panel">
      <button
        type="button"
        aria-label="Open in the panel"
        onClick={() => requestVerificationRun(run.id)}
        className="-mr-2 flex size-6 items-center justify-center rounded-[6px] text-muted-foreground hover:bg-foreground/[0.05] hover:text-foreground"
      >
        <PanelLeftIcon className="size-3.5 rotate-180" />
      </button>
    </Tip>
  )
  return (
    <section
      role={run.status === 'failed' || run.verdict === 'failure' ? 'alert' : 'status'}
      aria-label={'Verification: ' + s.label}
      data-testid="preview-run"
      data-status={run.status}
      data-verdict={run.verdict ?? undefined}
      className={CARD_BLEED + ' @container/thread-card my-1.5 flex min-w-0 flex-col overflow-hidden rounded-[6px] border border-surface-line dark:border-foreground/10 bg-surface !px-0'}
    >
      {run.steps.length ? (
        <>
          <VerificationRail run={run} action={open} />
          <div className="grid min-w-0 grid-cols-1 @md/thread-card:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
            <div className="flex items-center justify-center border-b border-surface-line p-3 @md/thread-card:border-r @md/thread-card:border-b-0 dark:border-foreground/10">
              <VerificationScene run={run} className="h-36 w-auto max-w-full @md/thread-card:h-[220px]" />
            </div>
            <VerificationSteps run={run} link={run.checkUrl} className="self-center" />
          </div>
        </>
      ) : (
        <VerificationStepless run={run} action={open} />
      )}
    </section>
  )
}

/**
 * A run without steps (a box whose bridge predates step reporting sends none): the rail alone, no graphic or list. A run that could not
 * run or found a regression sits in the red frame the step list gives the step that stopped a run, its reason under the rail in white.
 * A second line otherwise only when it says more than the label: why it was inconclusive.
 */
export function VerificationStepless({ run, action }: { run: VerificationRun; action?: React.ReactNode }) {
  const failed = run.status === 'failed'
  if (failed || (run.status === 'done' && run.verdict === 'failure')) {
    const text = failed ? (run.error ?? 'The run stopped before comparing') : (run.title ?? 'A route got worse')
    const cls = 'block px-[calc(var(--card-bleed,15px)-5px)] pt-1.5 pb-1 text-sm break-words whitespace-pre-wrap text-white'
    return (
      <div className="bg-destructive p-1 dark:bg-red-700">
        <VerificationRail run={run} action={action} framed />
        {!failed && run.checkUrl ? (
          <a href={run.checkUrl} target="_blank" rel="noreferrer" className={cls + ' hover:underline'}>
            {text}
          </a>
        ) : (
          <p data-selectable className={cls}>
            {text}
          </p>
        )}
      </div>
    )
  }
  const text = run.status === 'done' && run.verdict !== 'success' ? run.title : null
  const cls = 'block px-[calc(var(--card-bleed,15px)-1px)] py-2 text-sm break-words whitespace-pre-wrap text-muted-foreground'
  return (
    <>
      <VerificationRail run={run} action={action} />
      {text &&
        (run.checkUrl ? (
          <a href={run.checkUrl} target="_blank" rel="noreferrer" className={cls + ' hover:bg-foreground/[0.025]'}>
            {text}
          </a>
        ) : (
          <p data-selectable className={cls}>
            {text}
          </p>
        ))}
    </>
  )
}
