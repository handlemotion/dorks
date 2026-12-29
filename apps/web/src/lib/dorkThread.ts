import { SILENT_REPLY as SILENT, type Block } from '@dorks/shared'
import { isWakeNotice, type AgentBlock } from './chatWork'

// What a dork's thread shows of its turns (docs/modes.md, "Dorks"): what it said to the owner, the way a messages app shows texts. A
// dork texts; it does not think aloud. So the thread draws a turn's last message, an ack sent with its first tool call, and nothing
// it wrote while working: the over-long threads came from narration between tool calls and from a message the Stop hook sent back
// (infra/bridge guidance.ts, `brevityReason`) staying in view beside its rewrite.

/** The most words an ack sent with a turn's first tool call has ("On it.", "Got a worker on the billing API."); longer is narration. */
export const ACK_WORDS = 12

const words = (s: string) => s.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length

/** Whether a reply still being written may turn out to be silence: nothing yet, or the start of `(pass)` or `NOTHING NEW`. */
export const mightBeSilent = (text: string) => {
  const t = text.trim()
  return !t || SILENT.test(t) || ['(pass)', 'NOTHING NEW'].some((s) => s.startsWith(t))
}

/**
 * The ids of the messages of a dork's run of turns (the blocks between two of the owner's messages) that the thread draws. `running`:
 * the dork is still working on the last of them.
 * - Silence (`(pass)`, `NOTHING NEW`) is never drawn, and a reply still being written is held while it could spell one.
 * - A message another follows with nothing in between but a turn's end was replaced: the Stop hook sent it back and this is the
 *   rewrite (Claude continues the turn; Codex and the other runtimes run the rewrite as a turn of its own). Only the rewrite is drawn.
 * - Text a tool call follows is the dork at work: drawn only when it is the turn's first words and short (an ack). If a turn ends
 *   with nothing said after its last tool call, its last such text is drawn after all, so nothing it meant to say is lost.
 * - While the dork works, the message it is on is held (the typing dots show) until the next thing comes: a tool call, which makes
 *   it narration, a rewrite, or the turn's end. So the message the Stop hook sends back is never drawn, even for a moment.
 */
export function threadSaid(blocks: readonly AgentBlock[], running: boolean): Set<string> {
  const said = new Set<string>()
  let turn: { spoke: boolean; narration?: string; after: boolean } = { spoke: false, after: false }
  const endTurn = () => {
    if (!turn.after && turn.narration) said.add(turn.narration)
    turn = { spoke: false, after: false }
  }
  blocks.forEach((block, i) => {
    if (block.kind === 'turn') return endTurn()
    if (block.kind === 'tool') turn.after = false
    if (block.kind !== 'assistant') return
    if (block.streaming ? mightBeSilent(block.text) : SILENT.test(block.text)) {
      turn.after = true // a turn that ends on (pass) said what it meant to: nothing
      return
    }
    const next = blocks[i + 1]
    const afterTurn = blocks.slice(i + 1).find((b) => b.kind !== 'turn')
    turn.after = true
    if (afterTurn?.kind === 'assistant') return // replaced by the one after it
    if (next?.kind === 'tool') {
      turn.after = false
      if (!turn.spoke && !turn.narration && words(block.text) <= ACK_WORDS) {
        said.add(block.id)
        turn.spoke = true
      } else turn.narration = block.id
      return
    }
    if (running && !next) return // still the message it is on
    said.add(block.id)
    turn.spoke = true
  })
  if (!running) endTurn()
  return said
}

/** Whether a block in the open turn is an interactive prompt waiting on the owner rather than the dork typing. */
function isPendingPrompt(block: Block): boolean {
  switch (block.kind) {
    case 'question':
    case 'approval':
    case 'local':
    case 'input':
    case 'vault':
    case 'routine':
      return block.status === 'pending'
    case 'build':
      return block.approved === null && !block.withdrawn
    default:
      return false
  }
}

/**
 * Whether a working dork is currently composing a message (the typing dots should show), rather than working behind the scenes on
 * tools or waiting on the owner.
 * - Before any tool call in the current turn: true unless it is already spelling silence (`(pass)`), so a fresh message gets the
 *   typing bubble while the dork writes its confirmation or direct reply.
 * - Once a tool call has started in the current turn: false while any tool runs, while waiting on an owner prompt, or between tool
 *   calls; true again only when the dork starts writing a non-silent reply after its tools finish.
 */
export function dorkComposing(blocks: readonly Block[]): boolean {
  let hasTool = false
  let lastWork: Extract<Block, { kind: 'assistant' | 'tool' }> | undefined
  for (let i = blocks.length - 1; i >= 0; i--) {
    const b = blocks[i]!
    if (b.kind === 'user' || b.kind === 'turn' || (b.kind === 'crew' && b.direction === 'in') || isWakeNotice(b)) break
    if (isPendingPrompt(b)) return false
    if (b.kind === 'tool') {
      if (b.status === 'running') return false
      hasTool = true
      if (!lastWork) lastWork = b
    } else if (b.kind === 'assistant') {
      if (!lastWork) lastWork = b
    }
  }
  if (hasTool) return lastWork?.kind === 'assistant' && !mightBeSilent(lastWork.text)
  return lastWork?.kind === 'assistant' ? !mightBeSilent(lastWork.text) : true
}
