import type { Dork } from '@dorks/client'
import { chatMention, splitChatMentions } from '@dorks/shared'
import { isDork } from './screenKind'

/**
 * Where the composer's keys send (docs/architecture.md, "Composer"):
 *
 * - Enter: the primary button. Send, or Queue while the agent is working (the message waits for the end of its turn).
 * - ⌘ Enter (Ctrl Enter): the secondary button, "Send to <name>", while the draft mentions a worker or dork; without a mention
 *   there is no secondary button, and it is the same as Enter.
 * - ⌥ Enter (Alt Enter) while the agent works: send now, steering the running turn instead of queueing.
 * - Shift Enter: a new line.
 */
export type SendAction = 'send' | 'queue' | 'steer' | 'secondary'
export type SendKey = { key: string; shiftKey: boolean; metaKey: boolean; ctrlKey: boolean; altKey: boolean; isComposing?: boolean }
export type SendContext = { busy: boolean; canQueue: boolean; secondary: boolean }

export function sendAction(e: SendKey, ctx: SendContext): SendAction | null {
  if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return null
  const primary: SendAction = ctx.busy && ctx.canQueue ? 'queue' : 'send'
  if (e.metaKey || e.ctrlKey) return ctx.secondary ? 'secondary' : primary
  if (e.altKey) return ctx.busy ? 'steer' : 'send'
  return primary
}

/** The primary button's word: Queue while the agent works and a message would wait for its turn, else Send. */
export const primaryLabel = (ctx: Pick<SendContext, 'busy' | 'canQueue'>) => (ctx.busy && ctx.canQueue ? 'Queue' : 'Send')

/** What a chat gets from "Send to <name>": the text, then which chat it came from, as a mention it can follow. */
export const forwardTo = (text: string, from: { id: string; title: string }) => `${text.trim()}\n\n(from ${chatMention(from.id, from.title)})`

/** The top-level dorks a message mentions (`@Dove`), but not `except` (the chat it is sent to and the one it is sent from). */
export function mentionedDorks(text: string, all: readonly Dork[], except: readonly (string | undefined)[]): Dork[] {
  const ids = new Set(splitChatMentions(text).flatMap((p) => ('id' in p ? [p.id] : [])))
  return all.filter((d) => ids.has(d.id) && isDork(d) && !d.archived && !except.includes(d.id))
}
