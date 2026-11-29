import type { Block, PreviewRun } from '@dorks/shared'
import { workedFor } from '../lib/duration'
import { useNow } from './ShipCard'
import { PreviewScene } from './PreviewScene'

// A Preview environment A/B run in the thread (docs/services.md, "Preview environment"): the agent's preview_env_run shown as the
// space it runs in, not as a card. The scene fills floor by floor as the box reports its steps, each floor named beside it; a few
// words float in its corner: what is compared, how it stands, and where the result went.

type PreviewRunBlock = Extract<Block, { kind: 'previewRun' }>

const short = (sha: string) => sha.slice(0, 7)

function state(run: PreviewRun) {
  if (run.status === 'failed') return { label: 'Could not run', className: 'text-destructive' }
  if (run.status === 'running' || !run.verdict) return { label: 'Testing like production', className: 'text-foreground' }
  if (run.verdict === 'success') return { label: 'No regression', className: 'text-emerald-700 dark:text-emerald-400' }
  if (run.verdict === 'failure') return { label: 'Regressed', className: 'text-destructive' }
  return { label: 'Inconclusive', className: 'text-muted-foreground' }
}

export function PreviewRunCard({ block }: { block: PreviewRunBlock }) {
  const { run } = block
  const now = useNow(run.status === 'running')
  const took = workedFor((run.finishedAt ?? now) - run.startedAt)
  const s = state(run)
  const what = short(run.baseSha) + ' → ' + (run.draft ? 'your changes' : short(run.headSha))
  return (
    <section
      role={run.status === 'failed' || run.verdict === 'failure' ? 'alert' : 'status'}
      aria-label={'Preview environment, ' + what + ': ' + s.label}
      data-testid="preview-run"
      data-status={run.status}
      data-verdict={run.verdict ?? undefined}
      className="my-2 flex min-w-0 flex-col gap-1"
    >
      <PreviewScene run={run} className="max-w-[640px]">
        <p className={'text-sm font-medium ' + s.className}>{s.label}</p>
        <p className="text-xs text-muted-foreground tabular-nums">
          Preview environment · {what}
          {took ? ' · ' + took : ''}
        </p>
        {run.status === 'done' && run.checkUrl && (
          <a href={run.checkUrl} target="_blank" rel="noreferrer" className="mt-0.5 text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground">
            View the check
          </a>
        )}
        {run.status === 'done' && !run.checkUrl && run.draft && <p className="text-xs text-muted-foreground">Uncommitted changes: no check posted</p>}
      </PreviewScene>
      <ol className="sr-only">
        {run.steps.map((step, i) => (
          <li key={i}>
            {step.label}: {step.state}
            {step.detail ? ', ' + step.detail : ''}
          </li>
        ))}
      </ol>
      {run.status === 'failed' && run.error && (
        <pre data-selectable className="max-h-32 max-w-[640px] overflow-auto rounded-[6px] bg-destructive/[0.05] px-2.5 py-1.5 font-mono text-xs leading-5 whitespace-pre-wrap text-destructive">
          {run.error}
        </pre>
      )}
    </section>
  )
}
