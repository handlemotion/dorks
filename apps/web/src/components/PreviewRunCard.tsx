import { PanelRightOpenIcon } from 'lucide-react'
import { useSyncExternalStore } from 'react'
import type { Block, PreviewRun } from '@dorks/shared'
import { workedFor } from '../lib/duration'
import { CARD_BLEED, useNow } from './ShipCard'
import { PreviewScene } from './PreviewScene'
import { PreviewSteps } from './PreviewSteps'
import { Tip } from './Tip'

// A Preview environment A/B run in the thread (docs/services.md, "Preview environment"): a card the size of the shipping card. Its rail
// says how the run stands, what it compares and for how long, and opens the run in Chat details; under it, the graphic on the left and
// the steps as rows on the right. The panel's Preview tab shows the same run larger, with the error output when there is one.

type PreviewRunBlock = Extract<Block, { kind: 'previewRun' }>

/** The thread asked Chat details to show the Preview tab: bumped per ask, so a panel that mounts later (it was hidden) acts on it. */
let ask: { n: number; runId: string | null } = { n: 0, runId: null }
const listeners = new Set<() => void>()
/** Asks for the Preview tab showing run `runId` (an older run's card shows that run, not the latest). */
export function requestPreviewRun(runId: string) {
  ask = { n: ask.n + 1, runId }
  for (const l of listeners) l()
}
export const usePreviewRunRequest = () =>
  useSyncExternalStore(
    (l) => (listeners.add(l), () => void listeners.delete(l)),
    () => ask,
    () => ask,
  )

const short = (sha: string) => sha.slice(0, 7)

export function runState(run: PreviewRun) {
  if (run.status === 'failed') return { label: 'Could not run', className: 'text-destructive' }
  if (run.status === 'running' || !run.verdict) return { label: 'Preview', className: 'text-foreground' }
  if (run.verdict === 'success') return { label: 'No regression', className: 'text-emerald-700 dark:text-emerald-400' }
  if (run.verdict === 'failure') return { label: 'Regressed', className: 'text-destructive' }
  return { label: 'Inconclusive', className: 'text-muted-foreground' }
}

/** The run's rail: how it stands, what it compares, how long; `action` at its right end. */
export function PreviewRail({ run, action }: { run: PreviewRun; action?: React.ReactNode }) {
  const now = useNow(run.status === 'running')
  const took = workedFor((run.finishedAt ?? now) - run.startedAt)
  const s = runState(run)
  return (
    <div className="flex h-9 min-w-0 shrink-0 items-center gap-1.5 border-b border-surface-line px-[calc(var(--card-bleed,15px)-1px)] text-sm tabular-nums">
      <span className={s.className}>{s.label}</span>
      <span className="min-w-0 truncate text-muted-foreground">
        {short(run.baseSha)} → {run.draft ? 'uncommitted' : short(run.headSha)}
        {took ? ' · ' + took : ''}
      </span>
      {action && <span className="ml-auto flex shrink-0 items-center">{action}</span>}
    </div>
  )
}

export function PreviewRunCard({ block }: { block: PreviewRunBlock }) {
  const { run } = block
  const s = runState(run)
  return (
    <section
      role={run.status === 'failed' || run.verdict === 'failure' ? 'alert' : 'status'}
      aria-label={'Preview environment: ' + s.label}
      data-testid="preview-run"
      data-status={run.status}
      data-verdict={run.verdict ?? undefined}
      className={CARD_BLEED + ' my-1.5 flex min-w-0 flex-col overflow-hidden rounded-[6px] border border-surface-line bg-surface !px-0'}
    >
      <PreviewRail
        run={run}
        action={
          <Tip label="Open in the panel">
            <button
              type="button"
              aria-label="Open in the panel"
              onClick={() => requestPreviewRun(run.id)}
              className="-mr-1 flex size-7 items-center justify-center rounded-[6px] text-muted-foreground hover:bg-foreground/[0.05] hover:text-foreground"
            >
              <PanelRightOpenIcon className="size-4" />
            </button>
          </Tip>
        }
      />
      <div className="grid min-w-0 grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <div className="flex items-center justify-center border-r border-surface-line p-3">
          <PreviewScene run={run} className="h-[220px] w-auto max-w-full" />
        </div>
        <PreviewSteps run={run} link={run.checkUrl} className="self-center" />
      </div>
      {/* Why it could not run, here too: a narrow window has no Chat details to open. */}
      {run.status === 'failed' && run.error && (
        <pre
          data-selectable
          className="max-h-32 overflow-auto border-t border-surface-line bg-destructive/[0.05] px-[calc(var(--card-bleed,15px)-1px)] py-2 font-mono text-xs leading-5 whitespace-pre-wrap text-destructive"
        >
          {run.error}
        </pre>
      )}
    </section>
  )
}
