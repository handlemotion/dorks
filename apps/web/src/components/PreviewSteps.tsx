import { cn } from 'cn'
import type { PreviewRun } from '@dorks/shared'
import { STAGE_ICON } from './ShipCard'

// The Preview environment run's steps as rows: one per floor of the graphic, top floor first, 36px each, divided by hairlines. The step
// in play (the one running, or the last one once the run is done) is in the foreground colour; every other step is muted.

export function PreviewSteps({ run, link, className }: { run: PreviewRun; link?: string | null; className?: string }) {
  const n = run.steps.length
  const running = run.steps.findIndex((s) => s.state === 'running' || s.state === 'failed')
  const current = running >= 0 ? running : run.status === 'running' ? run.steps.findIndex((s) => s.state === 'pending') : n - 1
  const rows = run.steps.map((step, i) => ({ step, i })).reverse()
  return (
    <ol aria-label="steps" className={cn('flex min-w-0 flex-col', className)}>
      {rows.map(({ step, i }) => {
        const look = STAGE_ICON[step.state]
        const body = (
          <>
            <look.icon aria-label={look.label} className={'size-4 shrink-0 ' + look.className} />
            <span className={cn('min-w-0 truncate', i === current ? 'text-foreground' : 'text-muted-foreground')}>{step.label}</span>
            {step.detail && <span className={cn('ml-auto shrink-0 truncate pl-3 tabular-nums', step.state === 'failed' ? 'text-destructive' : 'text-muted-foreground')}>{step.detail}</span>}
          </>
        )
        const cls = 'flex h-9 min-w-0 items-center gap-2 px-[calc(var(--card-bleed,15px)-1px)] text-sm'
        return (
          <li key={i} data-step={step.state} className="border-b border-surface-line last:border-b-0">
            {link && i === n - 1 && run.status === 'done' ? (
              <a href={link} target="_blank" rel="noreferrer" className={cls + ' hover:bg-foreground/[0.025]'}>
                {body}
              </a>
            ) : (
              <div className={cls}>{body}</div>
            )}
          </li>
        )
      })}
    </ol>
  )
}
