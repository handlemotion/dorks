import type { Block, PreviewRun } from '@dorks/shared'
import { workedFor } from '../lib/duration'
import { CARD_BLEED, useNow } from './ShipCard'
import { PreviewScene } from './PreviewScene'

// A Preview environment A/B run in the thread (docs/services.md, "Preview environment"): the agent's preview_env_run shown as the
// space it runs in, not as a card. The scene fills floor by floor as the box reports its steps, each floor named beside it; a few
// words float in its corner: what is compared, how it stands, and where the result went.

type PreviewRunBlock = Extract<Block, { kind: 'previewRun' }>

const short = (sha: string) => sha.slice(0, 7)

function state(run: PreviewRun) {
  if (run.status === 'failed') return { label: 'Could not run', className: 'text-destructive' }
  if (run.status === 'running' || !run.verdict) return { label: 'Preview', className: 'text-foreground' }
  if (run.verdict === 'success') return { label: 'No regression', className: 'text-emerald-700 dark:text-emerald-400' }
  if (run.verdict === 'failure') return { label: 'Regressed', className: 'text-destructive' }
  return { label: 'Inconclusive', className: 'text-muted-foreground' }
}

export function PreviewRunCard({ block }: { block: PreviewRunBlock }) {
  const { run } = block
  const now = useNow(run.status === 'running')
  const took = workedFor((run.finishedAt ?? now) - run.startedAt)
  const s = state(run)
  const what = short(run.baseSha) + ' → ' + (run.draft ? 'uncommitted' : short(run.headSha))
  return (
    <section
      role={run.status === 'failed' || run.verdict === 'failure' ? 'alert' : 'status'}
      aria-label={'Preview environment, ' + what + ': ' + s.label}
      data-testid="preview-run"
      data-status={run.status}
      data-verdict={run.verdict ?? undefined}
      className={CARD_BLEED + ' my-1.5 flex min-w-0 flex-col overflow-hidden rounded-[6px] border border-surface-line bg-surface !px-0'}
    >
      {/* the rail: how it stands, what it compares, how long; the scene under it */}
      <p className="flex min-w-0 items-center gap-1.5 border-b border-surface-line px-[calc(var(--card-bleed,15px)-1px)] py-2 text-sm tabular-nums">
        <span className={s.className}>{s.label}</span>
        <span className="min-w-0 truncate text-muted-foreground">
          {what}
          {took ? ' · ' + took : ''}
        </span>
      </p>
      <PreviewScene run={run} link={run.checkUrl} />
      <ol className="sr-only">
        {run.steps.map((step, i) => (
          <li key={i}>
            {step.label}: {step.state}
            {step.detail ? ', ' + step.detail : ''}
          </li>
        ))}
      </ol>
      {run.status === 'failed' && run.error && (
        <pre data-selectable className="max-h-32 overflow-auto border-t border-surface-line bg-destructive/[0.05] px-2.5 py-1.5 font-mono text-xs leading-5 whitespace-pre-wrap text-destructive">
          {run.error}
        </pre>
      )}
    </section>
  )
}
