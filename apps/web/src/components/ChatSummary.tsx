import { useMemo } from 'react'
import type { Block } from '@dorks/shared'
import { useUsage } from '@dorks/client/react'
import { chatHeading, chatStats, dollars, tokensLabel, type ChatStats } from '../lib/chatSummary'
import { workedFor } from '../lib/duration'
import type { DorkView } from './SessionChat'
import { fullestUsed } from './UsageMenu'

/** The summary of an open worker, from its transcript: its title (else its first line), what its turns used, and what it waits on the owner for. */
export function WorkerSummary({ dork, blocks }: { dork: DorkView; blocks: readonly Block[] }) {
  const usage = useUsage()
  const stats = useMemo(() => chatStats(blocks), [blocks])
  const heading = useMemo(() => chatHeading(dork.title, blocks), [dork.title, blocks])
  const used = usage ? fullestUsed(usage, dork.provider) : undefined
  return <ChatSummary heading={heading} stats={stats} used={used} waiting={dork.needsAttention ? 'Waiting on you' : undefined} />
}

/**
 * The top of a worker's transcript: its short title as a large heading, then one muted line of what it has used (time worked,
 * tokens, cost, and a thin bar of the plan's fullest limit). No status word: the worker's face shows it. Only a worker that waits on
 * its owner says so, in amber.
 */
export function ChatSummary({
  heading,
  stats,
  used,
  waiting,
}: {
  heading: string
  stats: ChatStats
  /** The plan's fullest limit used, 0 to 1. */ used?: number
  /** What it waits on the owner for. */ waiting?: string
}) {
  const parts = [
    stats.workedMs > 0 ? workedFor(stats.workedMs) : undefined,
    stats.tokens ? tokensLabel(stats.tokens) : undefined,
    stats.costUsd !== undefined && stats.costUsd > 0 ? dollars(stats.costUsd) : undefined,
  ].filter((p): p is string => !!p)
  const share = used === undefined ? undefined : Math.round(Math.min(Math.max(used, 0), 1) * 100)
  const empty = !waiting && !parts.length && share === undefined
  return (
    <header data-testid="chat-summary" className="flex flex-col gap-2 pt-4 pb-2">
      <h2 className="text-2xl leading-tight font-semibold tracking-tight text-balance">{heading}</h2>
      {!empty && (
        <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-muted-foreground tabular-nums">
          {waiting && (
            <>
              <span className="font-medium text-amber-700 dark:text-amber-400">{waiting}</span>
              {(parts.length > 0 || share !== undefined) && <Dot />}
            </>
          )}
          {parts.map((p, i) => (
            <span key={p} className="flex items-center gap-2">
              {i > 0 && <Dot />}
              {p}
            </span>
          ))}
          {share !== undefined && (
            <span className="flex items-center gap-2">
              {parts.length > 0 && <Dot />}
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
      )}
    </header>
  )
}

const Dot = () => (
  <span aria-hidden className="text-muted-foreground/60">
    ·
  </span>
)
