import { useId } from 'react'
import { ChevronRightIcon } from 'lucide-react'
import { workedFor } from '../lib/duration'
import type { Subagent } from '../lib/progress'
import { useSeconds } from './AgentStatus'
import { DorkIcon } from './DorkIcon'

const SUBAGENT_COLORS = ['#f54646', '#9755f5', '#008fe0', '#00a86b', '#df408f', '#dc661c']

/** Derive the accent from the agent ID so it stays put as siblings finish or the transcript reloads. */
function subagentColor(id: string) {
  let hash = 0
  for (const char of id) hash = (Math.imul(hash, 31) + char.charCodeAt(0)) | 0
  return SUBAGENT_COLORS[(hash >>> 0) % SUBAGENT_COLORS.length]
}

const ROW = 'grid w-full min-w-0 grid-cols-[15px_minmax(0,1fr)_auto] items-start gap-x-2 gap-y-0.5'

/** Finished agents drop out of the live tree. Their tool steps stay in the transcript. */
export function SubagentStatus({ agents, onOpen }: { agents: readonly Subagent[]; onOpen?: (id: string) => void }) {
  const running = agents.filter((a) => a.status === 'running')
  const now = useSeconds(running.length > 0)
  const labelId = useId()
  if (running.length === 0) return null
  return (
    <div className="mb-3 min-w-0 text-(length:--text-message) text-muted-foreground select-none">
      <div className="flex items-center gap-2">
        <DorkIcon state="working" size={15} />
        <span id={labelId}>
          Running {running.length} {running.length === 1 ? 'subagent' : 'subagents'}
        </span>
      </div>
      <ul aria-labelledby={labelId} data-testid="subagents" className="mt-1.5">
        {running.map((agent) => {
          const words = (
            <>
              <DorkIcon state="working" still accent={subagentColor(agent.block.id)} size={15} className="mt-0.5" />
              <span className="min-w-0 wrap-anywhere text-foreground">{agent.title}</span>
              <span className="flex items-center gap-1 tabular-nums">
                {agent.since !== undefined && <span>{workedFor(now - agent.since)}</span>}
                {onOpen && <ChevronRightIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />}
              </span>
              {agent.step && <span className="status-shimmer col-start-2 col-end-4 min-w-0 wrap-anywhere">{agent.step}</span>}
            </>
          )
          return (
            <li key={agent.block.id} className="relative min-w-0 pt-2 pl-7">
              {/* Fade the guides together so the elbow and trunk stay the same tone where they meet. */}
              <span aria-hidden className="pointer-events-none absolute inset-y-0 left-[7px] w-4 opacity-20">
                <span className="absolute inset-x-0 top-0 h-[18px] rounded-bl-[5px] border-b border-l border-foreground" />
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
    </div>
  )
}
