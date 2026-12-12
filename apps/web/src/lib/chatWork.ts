import { mergeWaits, sumUsage, type Block, type TurnUsage } from '@dorks/shared'

export type AgentBlock = Exclude<Block, { kind: 'user' }>
type TurnEnd = Extract<AgentBlock, { kind: 'turn' }>
export type WorkPart = { work: AgentBlock[]; answer: AgentBlock[] }

export function waitsOnOwner(block: Block): boolean {
  // A merge card waits only while it still asks: not once its pull request merged or closed somewhere else, or a newer card replaced it.
  if (block.kind === 'merge') return mergeWaits(block)
  if (block.kind === 'local' || block.kind === 'input' || block.kind === 'approval' || block.kind === 'vault' || block.kind === 'question' || block.kind === 'routine')
    return block.status === 'pending'
  return block.kind === 'build' && block.approved === null && !block.withdrawn
}

function finishedPart(blocks: AgentBlock[], end?: TurnEnd): WorkPart {
  const finalIndex = blocks.findIndex((block) => block.kind === 'assistant' && block.id === end?.finalId)
  // Older, failed, interrupted and steered turns may have no final answer. Keep their latest text without marking it as final.
  const answerIndex = finalIndex >= 0 ? finalIndex : blocks.findLastIndex((block) => block.kind === 'assistant' && Boolean(block.text.trim()))
  const part: WorkPart = { work: [], answer: [] }
  blocks.forEach((block, index) => {
    const inAnswer = finalIndex >= 0 ? index >= finalIndex : index === answerIndex
    const visible = inAnswer || (block.kind === 'notice' && block.level === 'error')
    const section = visible ? part.answer : part.work
    section.push(block)
  })
  if (end?.outcome === 'stopped') part.answer.push(end)
  return part
}

/** A cut-off turn silent for longer than this before the next message is taken for dead at its last activity (the bridge's stall limit). */
export const QUIET_BEFORE_NEXT_MS = 30 * 60_000

/** Project the blocks between user messages into finished work and any activity still arriving. */
export function groupWork(blocks: AgentBlock[], startAt?: number, nextMessage?: { at?: number }) {
  const parts: WorkPart[] = []
  let durationMs = 0
  let live: AgentBlock[] = []
  let previousEnd: number | undefined
  const spent: (TurnUsage | undefined)[] = []
  for (const block of blocks) {
    if (block.kind !== 'turn') {
      live.push(block)
      continue
    }
    spent.push(block.usage)
    const part = finishedPart(live, block)
    if (part.work.length || part.answer.length) {
      parts.push(part)
      durationMs += previousEnd === undefined && startAt !== undefined ? Math.max(0, Math.min(block.durationMs, block.at - startAt)) : block.durationMs
    }
    live = []
    previousEnd = block.at
  }

  if (nextMessage && live.some((block) => block.kind === 'tool' || block.kind === 'assistant')) {
    const first = live.find((block) => 'at' in block && block.at !== undefined)
    const from = (previousEnd === undefined ? startAt : undefined) ?? (first && 'at' in first ? first.at : undefined) ?? previousEnd
    // A turn that went quiet long before the next message was not working until then: it died (its box restarted, its agent was
    // killed) and the message is the nudge that found it, hours later. Its time ends at the last thing it did.
    const last = live.reduce<number | undefined>((at, block) => ('at' in block && block.at !== undefined ? Math.max(at ?? 0, block.at) : at), undefined)
    const until = nextMessage.at !== undefined && last !== undefined && nextMessage.at - last > QUIET_BEFORE_NEXT_MS ? last : nextMessage.at
    if (from !== undefined && until !== undefined) durationMs += Math.max(0, until - from)
    // A message sent mid-turn cuts the group off with no final answer: its latest text stays under the line, as the last thing said.
    parts.push(finishedPart(live))
    live = []
  }
  // What the group's turns spent, when the agent reports it (Claude Code, Pi): shown beside "Worked for".
  return { parts, durationMs, live, usage: sumUsage(spent) }
}
