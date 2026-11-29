import { CircleCheckIcon, CircleXIcon } from 'lucide-react'
import { workedFor } from '../lib/duration'
import type { Subagent } from '../lib/progress'
import { useSeconds } from './AgentStatus'
import { CARD_BLEED } from './ShipCard'

/**
 * The subagents of the work in hand, as a card just above the status line: while one runs, each one the agent started since the
 * owner's last message is a row with what it was asked to do, what it is doing now and how long it has run. A row opens its call in
 * Progress. Gone once none runs: the run of tool lines in the thread keeps them.
 */
export function SubagentsCard({ agents, onOpen }: { agents: readonly Subagent[]; onOpen?: (keys: string[]) => void }) {
  const running = agents.filter((a) => a.status === 'running').length
  const now = useSeconds(running > 0)
  if (running === 0) return null
  return (
    <section
      aria-label={`Agents, ${running} of ${agents.length} running`}
      data-testid="subagents"
      className={`${CARD_BLEED} mb-3 flex min-w-0 flex-col gap-1 rounded-[6px] border border-surface-line bg-surface pt-2.5 pb-1.5`}
    >
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <span>Agents</span>
        <span className="tabular-nums">
          {running} of {agents.length} running
        </span>
      </p>
      <ul className="-mx-1.5 flex min-w-0 flex-col">
        {agents.map((agent) => (
          <li key={agent.block.id}>
            <AgentRow agent={agent} now={now} onOpen={onOpen} />
          </li>
        ))}
      </ul>
    </section>
  )
}

function AgentRow({ agent, now, onOpen }: { agent: Subagent; now: number; onOpen?: (keys: string[]) => void }) {
  const running = agent.status === 'running'
  const time = running && agent.since !== undefined ? workedFor(now - agent.since) : undefined
  const content = (
    <>
      <span aria-hidden className="flex size-4 shrink-0 items-center justify-center">
        {agent.status === 'running' ? (
          <span className="size-2 rounded-full bg-brand animate-pulse motion-reduce:animate-none" />
        ) : agent.status === 'failed' ? (
          <CircleXIcon className="size-4 text-destructive" />
        ) : (
          <CircleCheckIcon className="size-4 fill-muted-foreground/70 text-surface" />
        )}
      </span>
      <span className="sr-only">{running ? 'Running' : agent.status === 'failed' ? 'Failed' : 'Done'}:</span>
      <span className="flex min-w-0 flex-1 items-baseline gap-2">
        <span className={`shrink-0 truncate ${running ? 'text-foreground' : 'text-muted-foreground'} max-w-[60%]`}>{agent.title}</span>
        {agent.type && <span className="shrink-0 text-xs text-muted-foreground">{agent.type}</span>}
        {agent.step && <span className="min-w-0 truncate text-muted-foreground status-shimmer">{agent.step}</span>}
      </span>
      {time && (
        <span aria-hidden className="shrink-0 text-xs text-muted-foreground/75 tabular-nums">
          {time}
        </span>
      )}
    </>
  )
  const row = 'flex w-full min-w-0 items-center gap-2 rounded-(--control-radius) px-1.5 py-1 text-left text-sm leading-5'
  return onOpen ? (
    <button
      type="button"
      title="Show in Progress"
      onClick={() => onOpen([agent.block.id])}
      className={`${row} outline-none hover:bg-foreground/[0.04] focus-visible:ring-3 focus-visible:ring-ring/30`}
    >
      {content}
    </button>
  ) : (
    <div className={row}>{content}</div>
  )
}
