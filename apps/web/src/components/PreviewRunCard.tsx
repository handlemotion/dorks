import { GitCompareArrowsIcon } from 'lucide-react'
import { cn } from 'cn'
import type { Block, PreviewRun } from '@dorks/shared'
import { workedFor } from '../lib/duration'
import { CARD_BLEED, STAGE_ICON, useNow } from './ShipCard'
import { PreviewIsland } from './PreviewIsland'

// A Preview environment A/B run in the thread (docs/services.md, "Preview environment"): the agent's preview_env_run as a card of its
// steps, live as the box reports them (fresh data, base, head, Sentry, compare), then the verdict and the PR check. Same surface card as
// the to-dos and the build runs.

type PreviewRunBlock = Extract<Block, { kind: 'previewRun' }>

const VERDICT: Record<NonNullable<PreviewRun['verdict']>, { label: string; className: string }> = {
  success: { label: 'No regression', className: 'text-emerald-700 dark:text-emerald-400' },
  failure: { label: 'Regressed', className: 'text-destructive' },
  neutral: { label: 'Inconclusive', className: 'text-muted-foreground' },
}

const short = (sha: string) => sha.slice(0, 7)

function state(run: PreviewRun) {
  if (run.status === 'failed') return { label: 'Failed to run', className: 'text-destructive' }
  if (run.status === 'running' || !run.verdict) return { label: 'Running', className: '' }
  return VERDICT[run.verdict]
}

export function PreviewRunCard({ block }: { block: PreviewRunBlock }) {
  const { run } = block
  const live = run.status === 'running'
  const now = useNow(live)
  const took = workedFor((run.finishedAt ?? now) - run.startedAt)
  const s = state(run)
  const title = `Preview environment · ${short(run.baseSha)} → ${run.draft ? 'your changes' : short(run.headSha)}`
  return (
    <section
      role={run.status === 'failed' || run.verdict === 'failure' ? 'alert' : 'status'}
      aria-label={`${title}: ${s.label}`}
      data-testid="preview-run"
      data-status={run.status}
      data-verdict={run.verdict ?? undefined}
      className={`${CARD_BLEED} my-1.5 flex min-w-0 flex-col gap-2 rounded-[6px] border border-surface-line bg-surface pt-2.5 pb-2.5`}
    >
      <p className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        <GitCompareArrowsIcon aria-hidden className="size-3.5 shrink-0" />
        <span className="min-w-0 truncate">{title}</span>
        <span className="ml-auto flex shrink-0 items-center gap-1.5 pl-3 tabular-nums">
          <span className={s.className}>{s.label}</span>
          {took && (
            <>
              <span aria-hidden>·</span>
              <span>{took}</span>
            </>
          )}
        </span>
      </p>
      <div className="flex min-w-0 items-center gap-3">
        <PreviewIsland run={run} className="hidden aspect-[200/176] w-40 shrink-0 self-start sm:block" />
        <ol aria-label="steps" className="flex min-w-0 flex-1 flex-col">
          {run.steps.map((step, i) => {
            const look = STAGE_ICON[step.state]
            return (
              <li key={i} data-step={step.state} className="flex h-7 min-w-0 items-center gap-2 text-sm">
                <look.icon aria-label={look.label} className={`relative top-px -left-px size-4 shrink-0 ${look.className}`} />
                <span
                  className={cn('min-w-0 truncate', step.state === 'failed' ? 'text-destructive' : step.state === 'pending' || step.state === 'skipped' ? 'text-muted-foreground' : 'text-foreground')}
                >
                  {step.label}
                </span>
                {step.detail && <span className="ml-auto shrink-0 truncate pl-3 text-xs text-muted-foreground tabular-nums">{step.detail}</span>}
              </li>
            )
          })}
        </ol>
      </div>
      {/* The verdict is the Compare step's detail; under it, where the result went. */}
      {run.status === 'done' && run.checkUrl && (
        <a href={run.checkUrl} target="_blank" rel="noreferrer" className="self-start text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground">
          View the Dorks / Preview environment check
        </a>
      )}
      {run.status === 'done' && !run.checkUrl && run.draft && <p className="text-xs text-muted-foreground">Uncommitted changes: compared, no check posted</p>}
      {run.status === 'failed' && run.error && (
        <pre data-selectable className="max-h-32 overflow-auto rounded-[4px] bg-destructive/[0.05] px-2.5 py-1.5 font-mono text-xs leading-5 whitespace-pre-wrap text-destructive">
          {run.error}
        </pre>
      )}
    </section>
  )
}
