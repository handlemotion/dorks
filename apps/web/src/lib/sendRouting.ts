import type { Dork } from '@dorks/client'
import { chatMention, splitChatMentions } from '@dorks/shared'
import { isDork } from './screenKind'

/**
 * Where the composer's keys send (docs/architecture.md, "Composer"):
 *
 * - Enter: the primary button, Send. While the agent works it sends now: the message goes into the running turn and the agent reads
 *   it at once (the bridge steers it in), never into the queue.
 * - ⌥ Enter (Alt Enter) while the agent works: queue it for when the turn ends (the queue row above the box).
 * - ⌘ Enter (Ctrl Enter): the secondary button, "Send to <name>", while the draft mentions a worker or dork; without a mention
 *   there is no secondary button, and it queues while the agent works (sends when idle).
 * - Shift Enter: a new line.
 */
export type SendAction = 'send' | 'queue' | 'secondary'
export type SendKey = { key: string; shiftKey: boolean; metaKey: boolean; ctrlKey: boolean; altKey: boolean; isComposing?: boolean }
export type SendContext = { busy: boolean; canQueue: boolean; secondary: boolean }

export function sendAction(e: SendKey, ctx: SendContext): SendAction | null {
  if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return null
  const later: SendAction = ctx.busy && ctx.canQueue ? 'queue' : 'send'
  if (e.metaKey || e.ctrlKey) return ctx.secondary ? 'secondary' : later
  if (e.altKey) return later
  return 'send'
}

/** What a chat gets from "Send to <name>": the text, then which chat it came from, as a mention it can follow. */
export const forwardTo = (text: string, from: { id: string; title: string }) => `${text.trim()}\n\n(from ${chatMention(from.id, from.title)})`

/** The top-level dorks a message mentions (`@Dove`), but not `except` (the chat it is sent to and the one it is sent from). */
export function mentionedDorks(text: string, all: readonly Dork[], except: readonly (string | undefined)[]): Dork[] {
  const ids = new Set(splitChatMentions(text).flatMap((p) => ('id' in p ? [p.id] : [])))
  return all.filter((d) => ids.has(d.id) && isDork(d) && !d.archived && !except.includes(d.id))
}
