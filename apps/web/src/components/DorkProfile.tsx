import type { ReactNode } from 'react'
import { ChevronRightIcon } from 'lucide-react'
import { useAutomations, useDorkEvents, useUsage } from '@dorks/client/react'
import { Button } from '@dorks/ui/button'
import { DorkIcon, dorkIconState } from './DorkIcon'
import { fullestUsed } from './UsageMenu'
import { AGENT_NAMES, type DorkView } from './SessionChat'
import { since, upcoming } from '../lib/time'

type Session = { id: string; title: string; state: DorkView['state']; needsAttention?: boolean; lastActivityAt: number }

const SESSION_STATE: Record<string, string> = { creating: 'Starting', waking: 'Starting', working: 'Working', idle: 'Done', sleeping: 'Done', error: 'Failed' }

/** Every row of every card is one height, a title over one line of detail, so the cards read as one list. */
const ROW = 'flex h-14 w-full min-w-0 items-center gap-3 px-3.5'

/**
 * A dork's Details, the first tab beside its thread (docs/modes.md, "Dorks"), under the status row that names it: what it is for,
 * the coding sessions it runs, its routines, and the model and usage it runs on. Settings live with the dork, not in its composer.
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
    <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-(--details-edge) pt-4 pb-6" data-testid="dork-profile">
      {purpose && (
        <ProfileSection title="What it's for">
          <p className="line-clamp-4 px-3.5 py-3 text-sm">{purpose}</p>
        </ProfileSection>
      )}
      <ProfileSection title="Sessions">
        {sorted.length ? (
          sorted.map((s) => (
            <button key={s.id} type="button" onClick={() => onOpenSession(s.id)} className={`${ROW} text-left outline-none hover:bg-foreground/[0.03] focus-visible:bg-foreground/[0.05]`}>
              <DorkIcon size={14} state={dorkIconState(s.state, { attention: s.needsAttention })} />
              <RowText label={s.title} detail={`${s.needsAttention ? 'Needs you' : (SESSION_STATE[s.state] ?? s.state)} · ${since(s.lastActivityAt)}`} />
              <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            </button>
          ))
        ) : (
          <div className={ROW}>
            <RowText label="None yet" detail="It starts one when there is code to write." />
          </div>
        )}
      </ProfileSection>
      <ProfileSection title="Routines">
        {jobs.map((job) => (
          <div key={job.id} className={ROW}>
            <RowText label={job.name} detail={!job.enabled ? 'Paused' : job.nextRunAt ? `Next ${upcoming(job.nextRunAt)}` : 'When something happens'} />
          </div>
        ))}
        <div className={ROW}>
          <RowText label={jobs.length ? 'Another routine' : 'No routines yet'} detail="Ask it to check on something on a schedule." />
          {ask}
        </div>
      </ProfileSection>
      <ProfileSection title="Runs on">
        <div className={ROW}>
          <RowText label="Model" />
          <span className="truncate text-sm text-muted-foreground">{model ? `${AGENT_NAMES[dork.provider]} · ${model}` : AGENT_NAMES[dork.provider]}</span>
        </div>
        {used !== undefined && (
          <div className={ROW}>
            <RowText label="Usage" />
            <span
              role="meter"
              aria-label="Usage"
              aria-valuenow={Math.round(used * 100)}
              aria-valuemin={0}
              aria-valuemax={100}
              className="h-1.5 w-24 shrink-0 overflow-hidden rounded-full bg-foreground/[0.08]"
            >
              <span className="block h-full rounded-full bg-foreground/70" style={{ width: `${Math.min(100, Math.round(used * 100))}%` }} />
            </span>
            <span className="w-9 shrink-0 text-right text-sm text-muted-foreground tabular-nums">{Math.round(used * 100)}%</span>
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
      <div className="flex flex-col divide-y divide-border overflow-hidden rounded-[12px] border border-border bg-background">{children}</div>
    </section>
  )
}

/** A row's words: its title, and one line of detail under it when it has one. */
function RowText({ label, detail }: { label: string; detail?: string }) {
  return (
    <span className="flex min-w-0 flex-1 flex-col">
      <span className="truncate text-sm">{label}</span>
      {detail && <span className="truncate text-xs text-muted-foreground">{detail}</span>}
    </span>
  )
}
