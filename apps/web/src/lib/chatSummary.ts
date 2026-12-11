import { compactCount, sumUsage, titleFromMessage, usageTotal, type Block, type TurnUsage } from '@dorks/shared'

/** What a worker's turns added up to: the time its agent worked, the tokens it used and what they cost at API prices, the running turn's so far included. Absent when it reports none. */
export type ChatStats = { workedMs: number; tokens?: number; costUsd?: number }

export function chatStats(blocks: readonly Block[], live?: TurnUsage): ChatStats {
  let workedMs = 0
  const spent = []
  for (const block of blocks) {
    if (block.kind !== 'turn') continue
    workedMs += block.durationMs
    spent.push(block.usage)
  }
  const done = sumUsage(spent)
  // The running turn's total so far (the view's `liveUsage`) on top of the finished turns'. An agent that prices nothing mid-turn
  // leaves the cost at the finished turns' until its turn ends.
  const tokens = (done ? usageTotal(done) : 0) + (live ? usageTotal(live) : 0)
  const cost = done?.costUsd !== undefined || live?.costUsd !== undefined ? (done?.costUsd ?? 0) + (live?.costUsd ?? 0) : undefined
  return { workedMs, ...(done || live ? { tokens } : {}), ...(cost !== undefined ? { costUsd: cost } : {}) }
}

/**
 * When the turn that is running began, so its time can tick before it ends (a turn's time, tokens and cost arrive only with its end).
 * It is the first message since the last finished turn, or the agent's first step when nothing was sent (a turn an event woke); a
 * message sent mid-turn does not restart it. A first turn with nothing in the transcript yet began when the worker was made
 * (`createdAt`). Undefined when the transcript cannot say.
 */
export function runStart(blocks: readonly Block[], createdAt?: number): number | undefined {
  let asked: number | undefined
  let acted: number | undefined
  let first = true
  for (let i = blocks.length - 1; i >= 0; i--) {
    const b = blocks[i]
    if (b.kind === 'turn') {
      first = false
      break
    }
    if (b.kind === 'user' && b.at) asked = b.at
    else if ((b.kind === 'assistant' || b.kind === 'tool') && b.at) acted = b.at
  }
  if (asked !== undefined && acted !== undefined) return Math.min(asked, acted)
  return asked ?? acted ?? (first ? createdAt : undefined)
}

/** The heading's words: the worker's title (a short name the small model wrote from its first message), else the first line of that message. */
export function chatHeading(title: string | undefined, blocks: readonly Block[]): string {
  const named = title?.trim()
  if (named) return named
  const first = blocks.find((b) => b.kind === 'user')
  return (first?.kind === 'user' && titleFromMessage(first.text)) || 'New session'
}

/** "$0.42", "$12", "under $0.01". */
export function dollars(n: number): string {
  if (n > 0 && n < 0.01) return 'under $0.01'
  return `$${n >= 100 ? Math.round(n) : n.toFixed(2)}`
}

/** "1.2M tokens". */
export const tokensLabel = (n: number) => `${compactCount(n)} tokens`

export type SentryIssue = { url: string; id: string }

const SENTRY_ISSUE = /https:\/\/(?:[\w-]+\.)*sentry\.io\/(?:organizations\/[\w-]+\/)?issues\/(\d+)\/?/

/** The Sentry issue a routine started this worker on: its link in the first message, if there is one. */
export function sentryIssueOf(blocks: readonly Block[]): SentryIssue | undefined {
  const first = blocks.find((b) => b.kind === 'user')
  const match = first?.kind === 'user' ? SENTRY_ISSUE.exec(first.text) : null
  return match ? { url: match[0], id: match[1] } : undefined
}
