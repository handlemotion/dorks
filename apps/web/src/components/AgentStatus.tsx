import { useEffect, useState } from 'react'
import { ChevronRightIcon } from 'lucide-react'
import type { DorkState, TurnOutcome } from '@dorks/shared'
import { workedFor } from '../lib/duration'
import { statusStep, type ProgressToolBlock, type Subagent } from '../lib/progress'
import { DorkIcon, dorkIconState } from './DorkIcon'
import { SubagentStatus } from './SubagentStatus'

type Live = 'connecting' | 'live' | 'offline' | 'unauthorized'

/**
 * What the Dork is doing, said about the Dork (not its sandbox). Moving states shimmer and animate the dork icon.
 * `outcome` is how the latest turn ended: a turn the user stopped reads as Stopped, never as an error.
 */
function describeDork(name: string, state: DorkState | undefined, live: Live | undefined, outcome?: TurnOutcome | null, problem?: string): { label: string; moving?: boolean; failed?: boolean } {
  if (live === 'offline' || live === 'connecting') return { label: 'Reconnecting to the server…', moving: true }
  switch (state) {
    case 'creating':
      return { label: `${name} is starting up`, moving: true }
    case 'waking':
      return { label: `${name} is waking up`, moving: true }
    case 'working':
      return { label: `${name} is working`, moving: true }
    case 'idle':
      return outcome === 'stopped' ? { label: `${name} stopped` } : { label: `${name} is waiting for your next message` }
    case 'sleeping':
      return { label: `${name} is sleeping` }
    case 'error':
      return { label: problem || `${name} ran into a problem`, failed: true }
    default:
      return { label: 'Connecting…', moving: true }
  }
}

/** A second clock while `on`, for the step's running time. */
export function useSeconds(on: boolean) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!on) return
    setNow(Date.now())
    const t = window.setInterval(() => setNow(Date.now()), 1_000)
    return () => window.clearInterval(t)
  }, [on])
  return now
}

/**
 * The line at the end of the transcript that says what the Dork is doing: a dot and a few words (shimmering while something is
 * moving), announced politely to screen readers when it changes. `name` is the Dork's name when it has one. While it works, the
 * words are the step it is on and how long that has run (`since`). Running subagents are nested under this line.
 * With `onOpen` the line opens Progress on the current step.
 */
export function AgentStatus({
  state,
  live,
  outcome,
  attention,
  name = 'Dork',
  tool,
  since,
  onOpen,
  agents = [],
  onOpenAgent,
  problem,
}: {
  state?: DorkState
  live?: Live
  outcome?: TurnOutcome | null
  /** True when the dork is waiting on the owner (computer access, build approval, etc.). */
  attention?: boolean
  name?: string
  tool?: ProgressToolBlock
  since?: number
  onOpen?: () => void
  agents?: readonly Subagent[]
  onOpenAgent?: (id: string) => void
  /** Why the Dork is in error (the server's message), said on this line in red instead of a separate error row. */
  problem?: string
}) {
  const described = describeDork(name, state, live, outcome, problem)
  const working = state === 'working' && !!described.moving && live !== 'offline' && live !== 'connecting'
  const running = agents.filter((agent) => agent.status === 'running')
  const label = (working ? statusStep(tool, running.length) : undefined) ?? described.label
  const { moving } = described
  const iconState = dorkIconState(state, { working: moving, live, attention })
  const canOpen = Boolean(onOpen && working)
  const now = useSeconds(running.length > 0 || (working && since !== undefined))
  const time = working && since !== undefined ? workedFor(now - since) : undefined
  const words = (
    <>
      <DorkIcon state={iconState} size={15} />
      <span className={`min-w-0 ${described.failed ? 'text-destructive' : 'truncate'} ${moving ? 'status-shimmer' : ''}`}>{label}</span>
      {/* Hidden from screen readers: a clock ticking every second would be read out each time. */}
      {time && (
        <span aria-hidden className="shrink-0 text-muted-foreground/75 tabular-nums">
          {time}
        </span>
      )}
      {canOpen && <ChevronRightIcon aria-hidden className="-ml-1 size-3.5 shrink-0 text-muted-foreground/75" />}
    </>
  )
  return (
    <div className="min-w-0 text-(length:--text-message) text-muted-foreground select-none">
      <div role="status" aria-live="polite" className="flex min-w-0" data-testid="agent-status">
        {canOpen ? (
          <button
            type="button"
            onClick={onOpen}
            title="Show in Progress"
            className="flex max-w-full min-w-0 items-center gap-2 rounded-(--control-radius) text-left outline-none hover:text-foreground hover:[&>svg]:text-foreground focus-visible:ring-3 focus-visible:ring-ring/30"
          >
            {words}
          </button>
        ) : (
          <p className="flex max-w-full min-w-0 items-center gap-2">{words}</p>
        )}
      </div>
      {running.length > 0 && <SubagentStatus agents={running} now={now} onOpen={onOpenAgent} />}
    </div>
  )
}
