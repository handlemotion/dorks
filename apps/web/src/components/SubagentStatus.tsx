import { BotIcon, ChevronRightIcon } from 'lucide-react'
import { workedFor } from '../lib/duration'
import type { Subagent } from '../lib/progress'
import { useSeconds } from './AgentStatus'

/**
 * The running subagents, as lines in the status line's own style just above it: what each was asked to do, what it is doing now
 * (shimmering) and how long it has run. A line opens the agent's chat in Chat details. Finished agents drop out; the thread's tool line keeps them.
 */
export function SubagentStatus({ agents, onOpen }: { agents: readonly Subagent[]; onOpen?: (id: string) => void }) {
  const running = agents.filter((a) => a.status === 'running')
  const now = useSeconds(running.length > 0)
  if (running.length === 0) return null
  return (
    <ul aria-label="Running agents" data-testid="subagents" className="mb-2 flex min-w-0 flex-col gap-2 text-(length:--text-message) text-muted-foreground select-none">
      {running.map((agent) => {
        const words = (
          <>
            <BotIcon aria-hidden className="size-[15px] shrink-0" />
            <span className="shrink-0 truncate text-foreground/80 max-w-[50%]">{agent.title}</span>
            {agent.step && <span className="status-shimmer min-w-0 truncate">{agent.step}</span>}
            {agent.since !== undefined && (
              <span aria-hidden className="shrink-0 text-muted-foreground/75 tabular-nums">
                {workedFor(now - agent.since)}
              </span>
            )}
            {onOpen && <ChevronRightIcon aria-hidden className="-ml-1 size-3.5 shrink-0 text-muted-foreground/75" />}
          </>
        )
        return (
          <li key={agent.block.id} className="flex min-w-0">
            {onOpen ? (
              <button
                type="button"
                title="Show its chat"
                onClick={() => onOpen(agent.block.id)}
                className="flex max-w-full min-w-0 items-center gap-2 rounded-(--control-radius) text-left outline-none hover:text-foreground hover:[&>svg]:text-foreground focus-visible:ring-3 focus-visible:ring-ring/30"
              >
                {words}
              </button>
            ) : (
              <p className="flex max-w-full min-w-0 items-center gap-2">{words}</p>
            )}
          </li>
        )
      })}
    </ul>
  )
}
