import type { CreateDorkInput, Dork } from '@dorks/client'
import { chatMention, splitChatMentions } from '@dorks/shared'
import { isDork } from './screenKind'

/**
 * Where the composer's keys send (docs/architecture.md, "Composer"):
 *
 * - Enter: the primary button. Send, or Queue while the agent is working (the message waits for the end of its turn).
 * - ⌘ Enter (Ctrl Enter): the secondary button when there is one ("Send to <dork>" in a worker, "Send to worker" in a dork);
 *   without one, the same as Enter.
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

/** The dork a worker belongs to: its parent, when that is one of the listed top-level dorks. */
export const dorkOf = (worker: Pick<Dork, 'parentId'>, all: readonly Dork[]) => (worker.parentId ? all.find((d) => d.id === worker.parentId && isDork(d)) : undefined)

/** What a dork gets from "Send to <dork>" in a worker: the text, then which worker it came from, as a mention the dork can follow. */
export const forwardToDork = (text: string, from: { id: string; title: string }) => `${text.trim()}\n\n(from ${chatMention(from.id, from.title)})`

/**
 * "Send to worker" from a dork's chat: a new worker under the dork, set up like its newest worker (the same repository, build, place,
 * agent, model and effort), so it starts at once with the text as its first message. Null when the dork has no worker with a
 * repository yet: there is nothing to copy, so the New session form opens with the text instead.
 */
export function workerFromDork(dork: Pick<Dork, 'id'>, all: readonly Dork[], message: string): CreateDorkInput | null {
  const last = all.filter((d) => d.parentId === dork.id && !d.archived && !!d.repo).sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))[0]
  if (!last) return null
  return {
    parentId: dork.id,
    repo: last.repo,
    ...(last.buildId !== undefined ? { buildId: last.buildId } : {}),
    ...(last.location && last.location !== 'cloud' ? { location: last.location } : {}),
    ...(last.provider ? { provider: last.provider } : {}),
    ...((last.model ?? last.codexModel?.model) ? { model: last.model ?? last.codexModel?.model } : {}),
    ...((last.effort ?? last.codexModel?.effort) ? { effort: last.effort ?? last.codexModel?.effort } : {}),
    message,
  }
}

/** The top-level dorks a message mentions (`@Dove`), but not `except` (the chat it is sent to and the one it is sent from). */
export function mentionedDorks(text: string, all: readonly Dork[], except: readonly (string | undefined)[]): Dork[] {
  const ids = new Set(splitChatMentions(text).flatMap((p) => ('id' in p ? [p.id] : [])))
  return all.filter((d) => ids.has(d.id) && isDork(d) && !d.archived && !except.includes(d.id))
}
