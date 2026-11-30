import { PanelLeftIcon } from 'lucide-react'
import { cn } from 'cn'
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
  if (run.status === 'failed') return { label: 'Could not run', className: 'text-destructive' }
  if (run.status === 'running' || !run.verdict) return { label: 'Preview', className: 'text-foreground' }
  if (run.verdict === 'success') return { label: 'No regression', className: 'text-emerald-700 dark:text-emerald-400' }
  if (run.verdict === 'failure') return { label: 'Regressed', className: 'text-destructive' }
  return { label: 'Inconclusive', className: 'text-muted-foreground' }
}

/** The run's rail: how it stands, what it compares, how long; `action` at its right end. */
export function VerificationRail({ run, action }: { run: VerificationRun; action?: React.ReactNode }) {
  const now = useNow(run.status === 'running')
  const took = workedFor((run.finishedAt ?? now) - run.startedAt)
  const s = runState(run)
  return (
    <div className="flex h-9 min-w-0 shrink-0 items-center gap-1.5 border-b border-surface-line dark:border-foreground/10 px-[calc(var(--card-bleed,15px)-1px)] text-sm tabular-nums">
      <span className={s.className}>{s.label}</span>
      <span className="min-w-0 truncate text-muted-foreground">
        {short(run.baseSha)} → {run.draft ? 'uncommitted' : short(run.headSha)}
        {took ? ' · ' + took : ''}
      </span>
      {action && <span className="ml-auto flex shrink-0 items-center">{action}</span>}
    </div>
  )
}

export function VerificationCard({ block }: { block: VerificationBlock }) {
  const { run } = block
  const s = runState(run)
  return (
    <section
      role={run.status === 'failed' || run.verdict === 'failure' ? 'alert' : 'status'}
      aria-label={'Verification: ' + s.label}
      data-testid="preview-run"
      data-status={run.status}
      data-verdict={run.verdict ?? undefined}
      className={CARD_BLEED + ' my-1.5 flex min-w-0 flex-col overflow-hidden rounded-[6px] border border-surface-line dark:border-foreground/10 bg-surface !px-0'}
    >
      <VerificationRail
        run={run}
        action={
          <Tip label="Open in the panel">
            <button
              type="button"
              aria-label="Open in the panel"
              onClick={() => requestVerificationRun(run.id)}
              className="-mr-1 flex size-7 items-center justify-center rounded-[6px] text-muted-foreground hover:bg-foreground/[0.05] hover:text-foreground"
            >
              <PanelLeftIcon className="size-4 rotate-180" />
            </button>
          </Tip>
        }
      />
      {run.steps.length ? (
        <div className="grid min-w-0 grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
          <div className="flex items-center justify-center border-r border-surface-line dark:border-foreground/10 p-3">
            <VerificationScene run={run} className="h-[220px] w-auto max-w-full" />
          </div>
          <VerificationSteps run={run} link={run.checkUrl} className="self-center" />
        </div>
      ) : (
        <VerificationSummary run={run} />
      )}
    </section>
  )
}

/**
 * A run without steps (a box whose bridge predates step reporting sends none): one line with what the run said instead of an empty
 * graphic and an empty list. The error when it could not run, else the verdict's title, linked to the check when one was posted.
 */
export function VerificationSummary({ run }: { run: VerificationRun }) {
  const text =
    run.status === 'failed'
      ? (run.error ?? 'The run stopped before comparing')
      : (run.title ?? (run.status === 'running' ? 'Running base and head on production-like data' : 'Compared with the base on production-like data'))
  const cls = cn('block px-[calc(var(--card-bleed,15px)-1px)] py-2 text-sm break-words whitespace-pre-wrap', run.status === 'failed' ? 'text-destructive' : 'text-muted-foreground')
  if (run.checkUrl && run.status === 'done')
    return (
      <a href={run.checkUrl} target="_blank" rel="noreferrer" className={cls + ' hover:bg-foreground/[0.025] hover:text-foreground'}>
        {text}
      </a>
    )
  return (
    <p data-selectable className={cls}>
      {text}
    </p>
  )
}
