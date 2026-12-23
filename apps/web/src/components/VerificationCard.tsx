import { createContext, useContext, useState } from 'react'
import { ChevronUpIcon } from '@dorks/ui/icons'
import { cn } from '@dorks/ui/cn'
import type { Block, VerificationRun } from '@dorks/shared'
import { workedFor } from '../lib/duration'
import { CARD_FRAME, useNow } from './ShipCard'
import { AutoHeight } from './AutoHeight'
import { VerificationScene } from './VerificationScene'
import { VerificationSteps } from './VerificationSteps'

type VerificationBlock = Extract<Block, { kind: 'verificationRun' }>

const short = (sha: string) => sha.slice(0, 7)

export function runState(run: VerificationRun) {
  if (run.status === 'failed') return { label: 'Verification Blocked', className: 'text-destructive' }
  if (run.status === 'running' || !run.verdict) return { label: 'Verifying', className: 'text-foreground' }
  if (run.verdict === 'success') return { label: 'Verified', className: 'text-emerald-700 dark:text-emerald-400' }
  if (run.verdict === 'failure') return { label: 'Verification Failed', className: 'text-destructive' }
  return { label: 'Verification Blocked', className: 'text-muted-foreground' }
}

/** The run’s status and elapsed time. The framed rail sits inside an error block. */
function VerificationRail({ run, framed, onFold }: { run: VerificationRun; framed?: boolean; onFold?: () => void }) {
  const now = useNow(run.status === 'running')
  const took = workedFor((run.finishedAt ?? now) - run.startedAt)
  const s = runState(run)
  return (
    <div
      className={cn(
        'flex min-h-9 min-w-0 shrink-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 py-1 text-sm tabular-nums',
        framed ? 'bg-surface px-[calc(var(--card-inset,15px)-5px)]' : 'border-b border-surface-line last:border-b-0 dark:border-foreground/10 px-[calc(var(--card-inset,15px)-1px)]',
      )}
    >
      <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
        <span className={s.className}>{s.label}</span>
        <span className="text-muted-foreground">
          {run.draft ? 'Uncommitted' : short(run.headSha)}
          {took ? ' · ' + took : ''}
        </span>
      </div>
      {onFold && (
        <button
          type="button"
          onClick={onFold}
          aria-label="Fold this past run"
          aria-expanded
          className="-mr-1.5 flex size-7 shrink-0 items-center justify-center rounded-[6px] text-muted-foreground hover:bg-foreground/[0.05] hover:text-foreground"
        >
          <ChevronUpIcon className="size-4" />
        </button>
      )}
    </div>
  )
}

/** The id of the chat's newest Verification run: every older one folds to its compact card (`PastRun`). */
export const LatestVerification = createContext<string | undefined>(undefined)

/** The chat's newest Verification run, or undefined when it has none. */
export function latestVerification(blocks: Block[]): string | undefined {
  for (let i = blocks.length - 1; i >= 0; i--) {
    const b = blocks[i]!
    if (b.kind === 'verificationRun') return b.run.id
  }
  return undefined
}

export function VerificationCard({ block }: { block: VerificationBlock }) {
  const { run } = block
  const s = runState(run)
  // A run a newer one followed is history: it folds to one row (the graphic's top, what stopped it), easing like a build card on approve.
  // Opening it shows the whole card again; its rail folds it back.
  const latest = useContext(LatestVerification)
  const past = latest !== undefined && latest !== run.id && run.status !== 'running'
  const [open, setOpen] = useState(false)
  const folded = past && !open
  return (
    <section
      role={run.status === 'failed' || run.verdict === 'failure' ? 'alert' : 'status'}
      aria-label={'Verification: ' + s.label}
      data-testid="preview-run"
      data-status={run.status}
      data-verdict={run.verdict ?? undefined}
      data-past={past || undefined}
      className={CARD_FRAME + ' @container/thread-card my-1.5 flex min-w-0 flex-col overflow-hidden rounded-[6px] border border-surface-line dark:border-foreground/10 bg-surface !px-0'}
    >
      <AutoHeight>
        {folded ? (
          <PastRun key="past" run={run} onOpen={() => setOpen(true)} />
        ) : (
          <div key="full" className={past ? 'animate-in duration-300 fade-in motion-reduce:animate-none' : undefined}>
            {run.steps.length ? (
              <>
                <VerificationRail run={run} onFold={past ? () => setOpen(false) : undefined} />
                <div className="grid min-w-0 grid-cols-1 @md/thread-card:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
                  <div className="flex items-center justify-center border-b border-surface-line p-3 @md/thread-card:border-r @md/thread-card:border-b-0 dark:border-foreground/10">
                    <VerificationScene run={run} className="h-36 w-auto max-w-full @md/thread-card:h-[220px]" />
                  </div>
                  <VerificationSteps run={run} link={run.checkUrl} className="self-start" />
                </div>
              </>
            ) : (
              <VerificationStepless run={run} />
            )}
          </div>
        )}
      </AutoHeight>
    </section>
  )
}

/** What a past run comes down to in one line: why it stopped, the check that did not pass, else how many passed. */
export function pastReason(run: VerificationRun): string {
  if (run.status === 'failed') return run.error ?? 'The verification stopped'
  const off = run.observations?.find((o) => o.outcome !== 'passed')
  if (off) return off.observed
  const n = run.observations?.length ?? 0
  return n ? `${n} ${n === 1 ? 'check' : 'checks'} passed` : (run.title ?? '')
}

/**
 * A past run, folded: the top floors of its graphic on the left, cut by the card's bottom edge, then its state and what stopped it.
 * The whole row opens it.
 */
function PastRun({ run, onOpen }: { run: VerificationRun; onOpen: () => void }) {
  const s = runState(run)
  const took = run.finishedAt ? workedFor(run.finishedAt - run.startedAt) : ''
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-expanded={false}
      className="flex min-h-16 w-full min-w-0 animate-in items-stretch gap-3 pr-[calc(var(--card-inset,15px)-1px)] text-left duration-300 fade-in hover:bg-foreground/[0.025] motion-reduce:animate-none"
    >
      <span aria-hidden className="relative w-24 shrink-0 self-stretch overflow-hidden border-r border-surface-line dark:border-foreground/10">
        <VerificationScene run={run} className="absolute -top-3 left-1/2 h-28 w-auto max-w-none -translate-x-1/2" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col justify-center gap-0.5 py-2 text-sm">
        <span className="flex min-w-0 items-baseline gap-x-1.5 tabular-nums">
          <span className={cn('shrink-0 whitespace-nowrap', s.className)}>{s.label}</span>
          <span className="min-w-0 truncate text-muted-foreground">
            {run.draft ? 'Uncommitted' : short(run.headSha)}
            {took ? ' · ' + took : ''}
          </span>
        </span>
        <span className="truncate text-muted-foreground">{pastReason(run)}</span>
      </span>
    </button>
  )
}

/**
 * A run without steps (a box whose bridge predates step reporting sends none): the rail alone, no graphic or list. A run that could not
 * run or a check failed sits in the red frame the step list gives the step that stopped a run, its reason under the rail in white.
 * A second line otherwise only when it says more than the label: why it was inconclusive.
 */
function VerificationStepless({ run }: { run: VerificationRun }) {
  const failed = run.status === 'failed'
  if (failed || (run.status === 'done' && run.verdict === 'failure')) {
    const text = failed ? (run.error ?? 'The verification stopped') : (run.title ?? 'A check failed')
    const cls = 'block px-[calc(var(--card-inset,15px)-5px)] pt-1.5 pb-1 text-sm break-words whitespace-pre-wrap text-white'
    return (
      <div className="bg-destructive p-1 dark:bg-red-700">
        <VerificationRail run={run} framed />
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
  const cls = 'block px-[calc(var(--card-inset,15px)-1px)] py-2 text-sm break-words whitespace-pre-wrap text-muted-foreground'
  return (
    <>
      <VerificationRail run={run} />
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
