import { CircleXIcon } from 'lucide-react'
import { cn } from '@dorks/ui/cn'
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@dorks/ui/dropdown-menu'
import type { VerificationRun, VerificationStep, VerificationObservation } from '@dorks/shared'
import { STAGE_ICON } from './ShipCard'

// The Verification run's steps as rows: one per floor of the graphic, top floor first, 36px each, divided by hairlines. The step
// in play (the one running, or the last one once the run is done) is in the foreground colour; every other step is muted. The step that
// stopped the run sits in a solid red frame, 4px wide and taller at the bottom, where the run's error is written in white. A step that
// failed without stopping it (Compare, on a regression) counts its issues at the far right; hovering the count lists them.

export function VerificationSteps({ run, link, className }: { run: VerificationRun; link?: string | null; className?: string }) {
  const n = run.steps.length
  const running = run.steps.findIndex((s) => s.state === 'running' || s.state === 'failed')
  const current = running >= 0 ? running : run.status === 'running' ? run.steps.findIndex((s) => s.state === 'pending') : n - 1
  const rows = run.steps.map((step, i) => ({ step, i })).reverse()
  return (
    <ol aria-label="steps" className={cn('flex min-w-0 flex-col', className)}>
      {rows.map(({ step, i }) => {
        const look = STAGE_ICON[step.state]
        // Only the step that stopped the run is terminal; a failed step of a finished run has its issues instead.
        const terminal = step.state === 'failed' && run.status === 'failed'
        const issues = step.state === 'failed' && !terminal && step.issues?.length ? step.issues : null
        const body = (
          <>
            <look.icon aria-label={look.label} className={'size-4 shrink-0 ' + look.className} />
            <span className={cn('min-w-0 truncate @max-md/thread-card:wrap-anywhere @max-md/thread-card:whitespace-normal', i === current ? 'text-foreground' : 'text-muted-foreground')}>
              {step.label}
            </span>
            {issues ? (
              <Issues step={step} issues={issues} />
            ) : (
              step.detail && (
                <span
                  className={cn(
                    'ml-auto min-w-0 max-w-1/2 truncate pl-3 tabular-nums @max-md/thread-card:max-w-none @max-md/thread-card:col-span-2 @max-md/thread-card:col-start-2 @max-md/thread-card:row-start-2 @max-md/thread-card:ml-0 @max-md/thread-card:pl-0 @max-md/thread-card:text-xs @max-md/thread-card:wrap-anywhere @max-md/thread-card:whitespace-normal',
                    step.state === 'failed' ? 'text-destructive' : 'text-muted-foreground',
                  )}
                >
                  {step.detail}
                </span>
              )
            )}
          </>
        )
        const error = terminal ? run.error : null
        const cls = cn(
          'flex h-9 min-w-0 items-center gap-2 text-sm @max-md/thread-card:grid @max-md/thread-card:h-auto @max-md/thread-card:min-h-9 @max-md/thread-card:grid-cols-[auto_minmax(0,1fr)_auto] @max-md/thread-card:gap-y-1 @max-md/thread-card:py-2',
          error ? 'bg-surface px-[calc(var(--card-bleed,15px)-5px)]' : 'px-[calc(var(--card-bleed,15px)-1px)]',
        )
        if (error)
          return (
            <li key={i} data-step={step.state} className="bg-destructive p-1 dark:bg-red-700">
              <div className={cls}>{body}</div>
              <p data-selectable className="px-[calc(var(--card-bleed,15px)-5px)] pt-1.5 pb-1 text-sm break-words whitespace-pre-wrap text-white">
                {error}
              </p>
            </li>
          )
        return (
          <li key={i} data-step={step.state} className="border-b border-surface-line dark:border-foreground/10 last:border-b-0">
            {link && i === n - 1 && !run.observations && run.status === 'done' ? (
              <a href={link} target="_blank" rel="noreferrer" className={cls + ' hover:bg-foreground/[0.025]'}>
                {body}
              </a>
            ) : (
              <div className={cls}>{body}</div>
            )}
            {i === n - 1 && run.observations && <Observations observations={run.observations} checkUrl={link} />}
          </li>
        )
      })}
    </ol>
  )
}

function Issues({ step, issues }: { step: VerificationStep; issues: string[] }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        openOnHover
        delay={80}
        aria-label={issues.length + ' issues'}
        className="ml-auto flex h-7 shrink-0 items-center gap-1.5 rounded-[6px] pr-1 pl-2 text-destructive tabular-nums hover:bg-foreground/[0.05] data-popup-open:bg-foreground/[0.05]"
      >
        {issues.length}
        <CircleXIcon className="size-4 fill-red-500 text-surface dark:fill-red-400" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-80">
        <DropdownMenuGroup>
          {step.detail && <DropdownMenuLabel>{step.detail}</DropdownMenuLabel>}
          {issues.map((t, i) => (
            <DropdownMenuItem key={i} onClick={() => void navigator.clipboard?.writeText(t)} className="h-auto items-start py-1.5">
              <CircleXIcon className="mt-0.5 size-4 shrink-0 fill-red-500 text-white! dark:fill-red-400" />
              <span className="min-w-0 break-words whitespace-normal">{t}</span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function Observations({ observations, checkUrl }: { observations: VerificationObservation[]; checkUrl?: string | null }) {
  return (
    <div className="space-y-3 px-[calc(var(--card-bleed,15px)-1px)] pb-3 text-sm break-words">
      {observations.map((observation, i) => {
        const { icon: Icon, className } = STAGE_ICON[observation.outcome === 'passed' ? 'passed' : 'failed']
        return (
          <div key={i} className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-start gap-2">
            <Icon className={cn('mt-0.5 size-4', className)} aria-label={observation.outcome} />
            <div className="min-w-0 space-y-0.5">
              <p>{observation.expected}</p>
              <p className="text-muted-foreground">{observation.observed}</p>
              <p className="text-xs text-muted-foreground">{observation.evidence}</p>
            </div>
          </div>
        )
      })}
      {checkUrl && (
        <a className="underline underline-offset-2" href={checkUrl} target="_blank" rel="noreferrer">
          View GitHub Check
        </a>
      )}
    </div>
  )
}
