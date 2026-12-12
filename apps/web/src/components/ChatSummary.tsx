import { useMemo, useState } from 'react'
import type { Block, TurnUsage } from '@dorks/shared'
import { useUsage } from '@dorks/client/react'
import { chatHeading, chatStats, dollars, runStart, tokensLabel, type ChatStats } from '../lib/chatSummary'
import { workedFor } from '../lib/duration'
import { usePhoneThread } from '../phone/context'
import { screenChrome } from '../lib/screenKind'
import type { DorkView } from './SessionChat'
import { fullestUsed } from './UsageMenu'
import { useSeconds } from './AgentStatus'
import { MachineSegment } from './MachineSection'

/**
 * The summary of an open worker, from its transcript: its title (else its first line) and what its turns used. It is the top of the
 * transcript, so it shows once no older messages are left to load; a dork's thread has none, and the phone's top rail is native.
 */
export function WorkerSummary({
  dork,
  blocks,
  live,
  older,
}: {
  dork: DorkView
  blocks: readonly Block[]
  /** The running turn's tokens so far (the view's `liveUsage`). */ live?: TurnUsage
  older: boolean
}) {
  const phone = usePhoneThread()
  const usage = useUsage()
  const stats = useMemo(() => chatStats(blocks, live), [blocks, live])
  const heading = useMemo(() => chatHeading(dork.title, blocks), [dork.title, blocks])
  const used = usage ? fullestUsed(usage, dork.provider) : undefined
  // A turn that is running (or starting) counts up from where it began; the finished turns' time is already in `stats`.
  const running = dork.state === 'working' || dork.state === 'creating' || dork.state === 'waking'
  // When the transcript cannot say where the turn began, it counts from when it was first seen running here.
  const [seen, setSeen] = useState<number>()
  if (running && seen === undefined) setSeen(Date.now())
  if (!running && seen !== undefined) setSeen(undefined)
  const since = running ? (runStart(blocks, dork.createdAt) ?? seen) : undefined
  if (phone || older || screenChrome(dork).kind !== 'worker') return null
  return (
    <ChatSummary heading={heading} stats={stats} used={used} since={since} machine={<MachineSegment dorkId={dork.id} location={dork.location} resizing={dork.resizing} />} />
  )
}

/**
 * The top of a worker's transcript: its short title as a large heading, then one muted line of what it has used (time worked,
 * tokens, cost, the machine size, and a thin bar of the plan's fullest limit). No status word: the worker's face shows it.
 */
export function ChatSummary({
  heading,
  stats,
  used,
  since,
  machine,
}: {
  heading: string
  stats: ChatStats
  /** The plan's fullest limit used, 0 to 1. */ used?: number
  /** When the running turn began (ms): the time ticks up from it while it runs. */ since?: number
  /** The machine segment (MachineSegment), after the cost; it renders nothing when there is no size. */ machine?: React.ReactNode
}) {
  const now = useSeconds(since !== undefined)
  const live = since === undefined ? 0 : Math.max(0, now - since)
  // Always the full line, zeros included, so a worker that is just starting reads the same as one that has run.
  const parts = [workedFor(stats.workedMs + live), tokensLabel(stats.tokens ?? 0), dollars(stats.costUsd ?? 0)]
  const share = used === undefined ? undefined : Math.round(Math.min(Math.max(used, 0), 1) * 100)
  return (
    <header data-testid="chat-summary" className="flex flex-col gap-2 pt-4 pb-2">
      <h2 className="text-2xl leading-tight font-medium tracking-tight text-balance">{heading}</h2>
      {
        <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-muted-foreground tabular-nums">
          {parts.map((p, i) => (
            <span key={p} className="flex items-center gap-2">
              {i > 0 && <Dot />}
              {p}
            </span>
          ))}
          {machine}
          {share !== undefined && (
            <span className="flex items-center gap-2">
              <Dot />
              <span
                role="progressbar"
                aria-label={`Usage: ${share}% of the fullest limit used`}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={share}
                title={`Usage: ${share}% of the fullest limit used`}
                className="h-1 w-20 overflow-hidden rounded-full bg-foreground/10"
              >
                <span className={`block h-full rounded-full ${share >= 90 ? 'bg-destructive' : 'bg-foreground/45'}`} style={{ width: `${share}%` }} />
              </span>
            </span>
          )}
        </p>
      }
    </header>
  )
}

export const Dot = () => (
  <span aria-hidden className="text-muted-foreground/60">
    ·
  </span>
)
