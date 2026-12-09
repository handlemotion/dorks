import type { ReactNode } from 'react'
import { ChevronRightIcon } from 'lucide-react'
import { useAutomations, useDorkEvents, useUsage } from '@dorks/client/react'
import { Button } from '@dorks/ui/button'
import { Progress } from '@dorks/ui/progress'
import { DorkIcon, dorkIconState } from './DorkIcon'
import { fullestUsed } from './UsageMenu'
import { AGENT_NAMES, type DorkView } from './SessionChat'
import { since, upcoming } from '../lib/time'

type Session = { id: string; title: string; state: DorkView['state']; needsAttention?: boolean; lastActivityAt: number; statusNote?: string; preview?: string }

const SESSION_STATE: Record<string, string> = { creating: 'Starting', waking: 'Starting', working: 'Working', idle: 'Done', sleeping: 'Done', error: 'Failed' }

/**
 * A dork's Details, the first tab beside its thread (docs/modes.md, "Dorks"): who it is (its face, name and what it is for), the
 * coding sessions it runs, its routines, and the model and usage it runs on. Settings live with the dork, not in its composer.
 */
export function DorkProfile({ dork, sessions, onOpenSession, onAsk }: { dork: DorkView; sessions: Session[]; onOpenSession: (id: string) => void; onAsk?: (text: string) => void }) {
  const { view } = useDorkEvents(dork.id)
  const purpose = view.blocks.find((b) => b.kind === 'user')?.text.trim()
  const usage = useUsage()
  const used = usage ? fullestUsed(usage, dork.provider) : undefined
  const model = dork.agentModel ?? dork.model
  const sorted = [...sessions].sort((a, b) => b.lastActivityAt - a.lastActivityAt)
  // Its standing jobs (docs/automations.md, "Standing jobs"): automations whose runs wake this dork.
  const jobs = (useAutomations() ?? []).filter((a) => a.dorkId === dork.id)
  const ask = onAsk && (
    <Button size="sm" variant="outline" onClick={() => onAsk('Set up a routine: ')}>
      Ask
    </Button>
  )
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-(--details-edge) pt-8 pb-6" data-testid="dork-profile">
      <header className="flex flex-col items-center gap-3 px-4 text-center">
        <span className="relative flex size-16 items-center justify-center rounded-full bg-foreground/[0.06]">
          <DorkIcon size={34} state={dorkIconState(dork.state, { attention: dork.needsAttention })} />
          {dork.icon && (
            <span aria-hidden className="absolute -right-1 -bottom-1 flex size-7 items-center justify-center rounded-full bg-background text-base leading-none">
              {dork.icon}
            </span>
          )}
        </span>
        <div className="flex min-w-0 flex-col gap-1">
          <h2 className="truncate text-lg font-medium">{dork.title}</h2>
          {purpose && <p className="line-clamp-3 text-sm text-muted-foreground">{purpose}</p>}
        </div>
      </header>
      <ProfileSection title="Sessions">
        {sorted.length ? (
          sorted.map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => onOpenSession(s.id)}
              className="flex w-full min-w-0 items-center gap-3 px-3.5 py-2.5 text-left outline-none hover:bg-foreground/[0.03] focus-visible:bg-foreground/[0.05]"
            >
              <DorkIcon size={14} state={dorkIconState(s.state, { attention: s.needsAttention })} />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-sm">{s.title}</span>
                <span className="truncate text-xs text-muted-foreground">
                  {s.needsAttention ? 'Needs you' : (SESSION_STATE[s.state] ?? s.state)} · {since(s.lastActivityAt)}
                </span>
              </span>
              <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            </button>
          ))
        ) : (
          <ProfileRow label="None yet" detail="It starts a coding session when there is code to write." />
        )}
      </ProfileSection>
      <ProfileSection title="Routines">
        {jobs.map((job) => (
          <ProfileRow key={job.id} label={job.name} detail={!job.enabled ? 'Paused' : job.nextRunAt ? `Next ${upcoming(job.nextRunAt)}` : 'When something happens'} />
        ))}
        {jobs.length ? (
          <ProfileRow label="Another routine" detail="Tell it what to check and when." action={ask} />
        ) : (
          <ProfileRow label="No routines yet" detail="Ask it to check on something every morning, or when a PR changes." action={ask} />
        )}
      </ProfileSection>
      <ProfileSection title="Runs on">
        <ProfileRow label="Model" action={<span className="truncate text-sm text-muted-foreground">{model ? `${AGENT_NAMES[dork.provider]} · ${model}` : AGENT_NAMES[dork.provider]}</span>} />
        {used !== undefined && (
          <div className="flex flex-col gap-2 px-3.5 py-2.5">
            <div className="flex items-baseline justify-between gap-3">
              <span className="text-sm">Usage</span>
              <span className="text-sm text-muted-foreground tabular-nums">{Math.round(used * 100)}% used</span>
            </div>
            <Progress value={Math.round(used * 100)} aria-label="Usage" />
          </div>
        )}
      </ProfileSection>
    </div>
  )
}

function ProfileSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2" aria-label={title}>
      <h3 className="px-3.5 text-xs font-medium text-muted-foreground">{title}</h3>
      <div className="flex flex-col divide-y divide-border overflow-hidden rounded-[14px] border border-border bg-background">{children}</div>
    </section>
  )
}

function ProfileRow({ label, detail, action }: { label: string; detail?: string; action?: ReactNode }) {
  return (
    <div className="flex min-w-0 items-center gap-3 px-3.5 py-2.5">
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="text-sm">{label}</span>
        {detail && <span className="text-xs text-muted-foreground">{detail}</span>}
      </span>
      {action}
    </div>
  )
}
