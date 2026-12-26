import { SILENT_REPLY, sumUsage, type Block, type TurnUsage } from '@dorks/shared'

export type AgentBlock = Exclude<Block, { kind: 'user' }>
export type UserBlock = Extract<Block, { kind: 'user' }>
export type CrewBlock = Extract<Block, { kind: 'crew' }>
export type NoticeBlock = Extract<Block, { kind: 'notice' }>
export type ShipBlock = Extract<Block, { kind: 'ship' }>
type TurnEnd = Extract<AgentBlock, { kind: 'turn' }>
export type WorkPart = { work: AgentBlock[]; answer: AgentBlock[] }

export type ThreadEntry = { kind: 'user'; block: UserBlock } | { kind: 'peer'; block: CrewBlock } | { kind: 'wake'; block: NoticeBlock } | { kind: 'agent'; id: string; blocks: AgentBlock[] }

/** A note another dork left this chat (docs/crew.md): a message in the thread, like a teammate's. */
export const isPeerNote = (block: Block): block is CrewBlock => block.kind === 'crew' && block.note && block.direction === 'in'

/** An automated event (PR/CI/ship/merge/approval/preview notify, or standing job wake) that can start a new turn. */
export const isWakeNotice = (block: Block): block is NoticeBlock =>
  block.kind === 'notice' && (block.hook?.type === 'notify' || (!block.hook && block.level === 'info' && block.text.startsWith('Woken by the job ')))

/** Whether an agent entry has open work after its last completed turn (still mid-turn). */
function isMidTurn(blocks: readonly AgentBlock[]): boolean {
  for (let i = blocks.length - 1; i >= 0; i--) {
    const b = blocks[i]!
    if (b.kind === 'turn') return false
    if (b.kind === 'tool' || b.kind === 'assistant') return true
  }
  return false
}

/** Whether an agent entry contains real turn activity (not just carried-over ship cards, passive notices, or silent replies). */
function hasAgentActivity(blocks: readonly AgentBlock[]): boolean {
  return blocks.some((b) => {
    if (b.kind === 'assistant') return Boolean(b.text.trim()) && !SILENT_REPLY.test(b.text)
    if (b.kind === 'tool') return true
    if (b.kind === 'notice') return !b.hook && b.level === 'error'
    if (b.kind === 'turn') return b.outcome === 'stopped'
    if (b.kind === 'ship') return false
    return true
  })
}

/** Pulls ship blocks that arrived after the entry's last completed turn so they attach to the follow-up wake turn instead of the earlier one. */
function takePostTurnShips(blocks: AgentBlock[]): ShipBlock[] {
  let lastTurn = -1
  for (let i = blocks.length - 1; i >= 0; i--) {
    if (blocks[i]!.kind === 'turn') {
      lastTurn = i
      break
    }
  }
  const from = lastTurn >= 0 ? lastTurn + 1 : !hasAgentActivity(blocks) ? 0 : -1
  if (from < 0) return []
  const ships: ShipBlock[] = []
  const kept = blocks.slice(0, from)
  for (let i = from; i < blocks.length; i++) {
    const b = blocks[i]!
    if (b.kind === 'ship') ships.push(b)
    else kept.push(b)
  }
  if (ships.length) blocks.splice(0, blocks.length, ...kept)
  return ships
}

type RawEntry = ThreadEntry & { carried?: ShipBlock[] }

/** Keeps only wake triggers that actually start a turn (or sit at the live tail while working); returns carried ships when dropped. */
function pruneInactiveWakes(raw: readonly RawEntry[], working?: boolean): ThreadEntry[] {
  const out: ThreadEntry[] = []
  for (let i = 0; i < raw.length; i++) {
    const entry = raw[i]!
    if (entry.kind !== 'wake') {
      out.push(entry)
      continue
    }
    const next = raw[i + 1]
    const nextIsAgent = next?.kind === 'agent'
    const active = nextIsAgent && hasAgentActivity(next.blocks)
    const atTailWorking = Boolean(working) && (i === raw.length - 1 || (nextIsAgent && i + 1 === raw.length - 1))
    if (active || atTailWorking) {
      out.push({ kind: 'wake', block: entry.block })
      continue
    }
    const tailShips = nextIsAgent ? next.blocks.filter((b): b is ShipBlock => b.kind === 'ship') : (entry.carried ?? [])
    if (nextIsAgent) i++
    if (!tailShips.length) continue
    const prev = out.at(-1)
    if (prev?.kind === 'agent') prev.blocks.push(...tailShips)
    else out.push({ kind: 'agent', id: tailShips[0]!.id, blocks: [...tailShips] })
  }
  return out
}

/**
 * Splits transcript blocks into user messages, peer notes, automated wake-up triggers and the agent's work between them.
 * - Automated wake-ups only appear when they actually start a turn (or sit at the end while the agent is actively working).
 * - Ship cards that arrive right after a completed turn and immediately before a wake-up carry into that wake-up turn so they
 *   render after the follow-up turn's final response toolbar rather than splitting the thread above live work.
 */
export function splitEntries(blocks: readonly Block[], { workerNote, working }: { workerNote?: (peerId: string) => boolean; working?: boolean } = {}): ThreadEntry[] {
  const raw: RawEntry[] = []
  let pendingWake: NoticeBlock | undefined

  const pushAgent = (block: AgentBlock) => {
    const last = raw.at(-1)
    if (last?.kind === 'agent') last.blocks.push(block)
    else raw.push({ kind: 'agent', id: block.id, blocks: [block] })
  }

  const emitWake = (block: NoticeBlock) => {
    const last = raw.at(-1)
    const carried = last?.kind === 'agent' ? takePostTurnShips(last.blocks) : []
    raw.push({ kind: 'wake', block, ...(carried.length ? { carried } : {}) })
    if (carried.length) raw.push({ kind: 'agent', id: carried[0]!.id, blocks: [...carried] })
  }

  for (const block of blocks) {
    if (block.kind === 'user') {
      pendingWake = undefined
      raw.push({ kind: 'user', block })
    } else if (isPeerNote(block) && !workerNote?.(block.peer.id)) {
      pendingWake = undefined
      raw.push({ kind: 'peer', block })
    } else if (isWakeNotice(block)) {
      const last = raw.at(-1)
      if (last?.kind === 'agent' && isMidTurn(last.blocks)) pendingWake = block
      else emitWake(block)
    } else {
      pushAgent(block)
      if (block.kind === 'turn' && pendingWake) {
        const wake = pendingWake
        pendingWake = undefined
        emitWake(wake)
      }
    }
  }

  return pruneInactiveWakes(raw, working)
}

/** The thread's blocks without the setup cards that were answered: the answer wakes the agent, and that event's bubble says it. */
export function withoutSettledCards(blocks: Block[]): Block[] {
  const settled = (b: Block) => b.kind === 'approval' && b.status !== 'pending'
  return blocks.some(settled) ? blocks.filter((b) => !settled(b)) : blocks
}

export function waitsOnOwner(block: Block): boolean {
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
