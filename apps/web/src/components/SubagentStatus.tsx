import { ChevronRightIcon } from '@dorks/ui/icons'
import { workedFor } from '../lib/duration'
import type { Subagent } from '../lib/progress'
import { WorkerFace } from './DorkFace'
import { ShimmerStatus } from './ShimmerTitle'

const ROW = 'grid w-full min-w-0 grid-cols-[15px_minmax(0,1fr)_auto] items-start gap-x-2 gap-y-0.5'

/** Running subagents branch from the main status icon. */
export function SubagentStatus({ agents, now, onOpen }: { agents: readonly Subagent[]; now: number; onOpen?: (id: string) => void }) {
  return (
    <ul aria-label="Running subagents" data-testid="subagents" className="mt-3">
      {agents.map((agent) => {
        const words = (
          <>
            {/* Each subagent its own face, from its call's id, so it stays put as siblings finish or the transcript reloads. Still: the line above moves. */}
            <WorkerFace id={agent.block.id} state="awake" size={15} className="mt-0.5" />
            <span className="min-w-0 wrap-anywhere text-foreground">{agent.title}</span>
            <span className="flex items-center gap-1 tabular-nums">
              {agent.since !== undefined && <span>{workedFor(now - agent.since)}</span>}
              {onOpen && <ChevronRightIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />}
            </span>
            {agent.step && <ShimmerStatus text={agent.step} className="col-start-2 col-end-4 min-w-0 wrap-anywhere" />}
          </>
        )
        return (
          <li key={agent.block.id} className="relative min-w-0 pt-2 pl-7">
            {/* Fade the guides together so the elbow and trunk stay the same tone where they meet. */}
            <span aria-hidden className="pointer-events-none absolute inset-y-0 left-[7px] w-4 opacity-20">
              {/* The first guide reaches up through the gap under the status line. */}
              <span className="absolute inset-x-0 top-0 h-[18px] rounded-bl-[5px] border-b border-l border-foreground [li:first-child_&]:-top-1.5 [li:first-child_&]:h-6" />
              <span className="absolute top-3 bottom-0 left-0 border-l border-foreground [li:last-child_&]:hidden" />
            </span>
            {onOpen ? (
              <button
                type="button"
                title="Show its chat"
                onClick={() => onOpen(agent.block.id)}
                className={`${ROW} rounded-(--control-radius) text-left outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/30`}
              >
                {words}
              </button>
            ) : (
              <div className={ROW}>{words}</div>
            )}
          </li>
        )
      })}
    </ul>
  )
}
