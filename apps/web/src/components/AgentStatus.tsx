import { useErrorToast } from '../lib/errorToast'
import { useEffect, useState } from 'react'
import { ChevronRightIcon } from '@dorks/ui/icons'
import { MAC_STAGE_LABELS, resizeLine, waitStatusLine, type DorkState, type DorkWait, type MacStage, type Resizing, type TurnOutcome } from '@dorks/shared'
import { workedFor } from '../lib/duration'
import { statusStep, type ProgressToolBlock, type Subagent } from '../lib/progress'
import { dorkIconState } from './DorkIcon'
import { DorkFace } from './DorkFace'
import { usePhoneThread } from '../phone/context'
import { ShimmerStatus } from './ShimmerTitle'
import { SubagentStatus } from './SubagentStatus'
import { ThreadAvatar, type ThreadAvatarOf } from './ThreadAvatar'

type Live = 'connecting' | 'live' | 'offline' | 'unauthorized'

/**
 * What the Dork is doing, said about the Dork (not its sandbox). Moving states shimmer and animate the dork icon.
 * `outcome` is how the latest turn ended: a turn the user stopped reads as Stopped, never as an error.
 */
export function describeDork(
  name: string,
  state: DorkState | undefined,
  live: Live | undefined,
  outcome?: TurnOutcome | null,
  macStage?: MacStage,
  resizing?: Pick<Resizing, 'direction' | 'to'> | null,
  waits?: readonly DorkWait[] | null,
): { label: string; moving?: boolean; failed?: boolean } {
  if (live === 'offline' || live === 'connecting') return { label: 'Reconnecting to the server…', moving: true }
  // Grow on Demand: the box is changing size and the turn carries on by itself, so it reads like work, never like a problem.
  if (resizing && state !== 'error') return { label: resizeLine(resizing), moving: true }
  // A Mac worker's VM takes a few minutes to come up (docs/mac-workers.md): say which step it is on.
  if (macStage && (state === 'creating' || state === 'waking')) return { label: `${MAC_STAGE_LABELS[macStage]}…`, moving: true }
  switch (state) {
    case 'creating':
      return { label: `${name} is starting up`, moving: true }
    case 'waking':
      return { label: `${name} is waking up`, moving: true }
    case 'working':
      return { label: `${name} is working`, moving: true }
    case 'idle':
      if (outcome === 'stopped') return { label: `${name} stopped` }
      if (waits?.length) return { label: waitStatusLine(waits) }
      return { label: `${name} is waiting for your next message` }
    case 'sleeping':
      return waits?.length ? { label: waitStatusLine(waits) } : { label: `${name} is sleeping` }
    case 'error':
      return { label: `${name} ran into a problem`, failed: true }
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
/**
 * The end of a dork's message thread (docs/modes.md, "Dorks"): while it works, three dots in a bubble, the way a friend is typing, and
 * nothing more (its work is never shown there); nothing while it waits. A problem is a short red line (and a toast, as on the status line).
 */
export function DorkTyping({
  state,
  live,
  outcome,
  problem,
  avatar,
}: { state?: DorkState; live?: Live; outcome?: TurnOutcome | null; problem?: string; avatar?: ThreadAvatarOf } & Record<string, unknown>) {
  const described = describeDork('Dork', state, live, outcome)
  useErrorToast(described.failed ? problem || described.label : undefined)
  if (described.failed)
    return (
      <p role="alert" className="self-center text-center text-xs text-destructive">
        {problem || described.label}
      </p>
    )
  if (!described.moving) return null
  return (
    // The dork's face floats in the rail beside the dots, like beside its last bubble (ThreadAvatar), reading while it works.
    <div className="relative ml-(--thread-rail) w-fit">
      <ThreadAvatar of={avatar} state="working" />
      <div role="status" aria-live="polite" aria-label="Typing" data-testid="dork-typing" className="flex w-fit items-center gap-1 rounded-[12px] bg-(--dork-bubble) px-3.5 py-3 select-none">
        {[0, 150, 300].map((delay) => (
          <span key={delay} aria-hidden className="size-1.5 rounded-full bg-muted-foreground/70 motion-safe:animate-pulse" style={{ animationDelay: `${delay}ms` }} />
        ))}
      </div>
    </div>
  )
}

/** Whether a dork's thread ends in typing dots: it is working and nothing failed (see DorkTyping). */
export const dorkTyping = (state?: DorkState, live?: Live, outcome?: TurnOutcome | null) => {
  const described = describeDork('Dork', state, live, outcome)
  return !described.failed && !!described.moving
}

/** The line's text: the step the turn is on while it works, else what the worker is doing. A box changing size says that instead of a step. */
/** The reason with what to do next. One that already says it (a start failure names its own retry) gets no second hint. */
const withNextStep = (problem: string) => (/send a message/i.test(problem) ? problem : `${problem} Send a message to start it again.`)

function statusLabel(o: { working: boolean; resizing: Resizing | null | undefined; tool: Parameters<typeof statusStep>[0]; running: number; fallback: string }): string {
  return (o.working && !o.resizing ? statusStep(o.tool, o.running) : undefined) ?? o.fallback
}

function StatusFace({ state, seed }: { state: ReturnType<typeof dorkIconState>; seed?: string }) {
  const phone = usePhoneThread()
  return <DorkFace state={state} seed={seed} size={phone ? 19 : 15} />
}

const isLiveWorking = (state: DorkState | undefined, moving: boolean | undefined, live: Live | undefined) => state === 'working' && !!moving && live !== 'offline' && live !== 'connecting'

function StatusLine({
  iconState,
  seed,
  label,
  moving,
  time,
  onOpen,
}: {
  iconState: ReturnType<typeof dorkIconState>
  seed?: string
  label: string
  moving?: boolean
  time?: string
  onOpen?: () => void
}) {
  const words = (
    <>
      <StatusFace state={iconState} seed={seed} />
      {moving ? <ShimmerStatus text={label} className="min-w-0 truncate" /> : <span className="min-w-0 truncate">{label}</span>}
      {/* Hidden from screen readers: a clock ticking every second would be read out each time. */}
      {time && (
        <span aria-hidden className="shrink-0 text-muted-foreground/75 tabular-nums">
          {time}
        </span>
      )}
      {onOpen && <ChevronRightIcon aria-hidden className="-ml-1 size-3.5 shrink-0 text-muted-foreground/75" />}
    </>
  )
  return (
    <div role="status" aria-live="polite" className="flex min-w-0" data-testid="agent-status">
      {onOpen ? (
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
  )
}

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
  seed,
  macStage,
  resizing,
  waits,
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
  /** The server's error message: said under the line while the worker is in error, and in a toast. */
  problem?: string
  /** The worker's face seed (its id): the line leads with its face alone, as the sidebar draws it. */
  seed?: string
  /** A Mac worker's VM on its way up. */
  macStage?: MacStage
  /** The worker's box is changing size (Grow on Demand): its line says so in place of the step. */
  resizing?: Resizing | null
  /** Active durable waits the worker is asleep on: shown in place of "is sleeping" so it does not read as dead. */
  waits?: readonly DorkWait[] | null
}) {
  const phone = usePhoneThread()
  const described = describeDork(name, state, live, outcome, macStage, resizing, waits)
  useErrorToast(described.failed ? problem || described.label : undefined)
  const working = isLiveWorking(state, described.moving, live)
  const running = agents.filter((agent) => agent.status === 'running')
  const label = statusLabel({ working, resizing, tool, running: running.length, fallback: described.label })
  const iconState = dorkIconState(state, { working: described.moving, live, attention, resizing: !!resizing })
  // On iOS, the bottom status line only appears while working (showing the live command/step).
  const showLine = !phone || working
  const showProblem = Boolean(described.failed && problem)
  const showAgents = running.length > 0
  const now = useSeconds(showAgents || (working && since !== undefined))
  const time = working && since !== undefined ? workedFor(now - since) : undefined
  if (!showLine && !showProblem && !showAgents) return null
  return (
    <div className="min-w-0 text-(length:--text-message) text-muted-foreground select-none">
      {showLine && <StatusLine iconState={iconState} seed={seed} label={label} moving={described.moving} time={time} onOpen={working ? onOpen : undefined} />}
      {/* Why it failed and what to do, kept on screen: a toast alone is gone before a reason like a missing token grant is read, or by
          the time someone opens a worker whose turn died overnight. */}
      {showProblem && (
        <p role="alert" data-testid="agent-problem" className={`${showLine ? 'mt-1 pl-[23px]' : 'pl-2'} max-w-[68ch] text-sm text-pretty text-destructive select-text`}>
          {withNextStep(problem!)}
        </p>
      )}
      {showAgents && <SubagentStatus agents={running} now={now} onOpen={onOpenAgent} />}
    </div>
  )
}
