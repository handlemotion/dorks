import { ForwardIcon } from 'lucide-react'
import { WORKER_ATTACHMENT } from '@dorks/shared'
import { Reference } from './Reference'

// Forwarding and reactions (docs/crew.md): what a dork does with its owner's message instead of answering it. Quiet marks on the owner's
// own bubble, never a bubble of their own: the dork's reaction on its corner, the workers it forwarded the message to under it, and in
// a worker's chat the dork that forwarded the owner's words to it, over them.

/** The dork's reaction, a chip on the bubble's bottom corner as a messaging app draws one. Its row leaves room under the bubble for it. */
export function ReactionChip({ emoji }: { emoji?: string }) {
  if (!emoji) return null
  return (
    <span
      role="img"
      aria-label={`Reacted ${emoji}`}
      data-testid="reaction"
      className="pointer-events-none absolute -bottom-3.5 -left-2 flex h-6 min-w-6 items-center justify-center rounded-full bg-background px-1 text-[13px] leading-none shadow-sm ring-1 ring-border select-none"
    >
      {emoji}
    </span>
  )
}

/** A message of images alone has no bubble to put the reaction on: it sits under them. */
export function LooseReaction({ emoji, bubble }: { emoji?: string; bubble: string }) {
  if (!emoji || bubble) return null
  return (
    <span className="relative mb-3 h-0 w-fit self-end pl-2">
      <ReactionChip emoji={emoji} />
    </span>
  )
}

/** The room a bubble's row leaves under it for its reaction chip. */
export const reactionRoom = (emoji?: string) => (emoji ? ' mb-3' : '')

/** Under the owner's message in a dork's chat: "Forwarded to" each worker it went to, as the inline worker chip that opens it. */
export function ForwardedTo({ workers }: { workers?: { id: string; title: string }[] }) {
  if (!workers?.length) return null
  return (
    <p data-testid="forwarded-to" className="flex max-w-[80%] flex-wrap items-baseline justify-end gap-x-1 self-end text-right text-xs text-muted-foreground">
      <ForwardIcon aria-hidden className="size-3 shrink-0 self-center" />
      <span>Forwarded to</span>
      {workers.map((w, i) => (
        <span key={w.id}>
          <Reference href={WORKER_ATTACHMENT + w.id} text={w.title || 'a worker'} />
          {i < workers.length - 1 ? ',' : ''}
        </span>
      ))}
    </p>
  )
}

/** Over the owner's words in a worker's chat: which dork forwarded them. */
export function ForwardedBy({ forwarded }: { forwarded?: { by: { id: string; title: string } } }) {
  if (!forwarded) return null
  const { by } = forwarded
  return (
    <p data-testid="forwarded-by" className="flex items-center gap-1 self-end text-xs text-muted-foreground select-none">
      <ForwardIcon aria-hidden className="size-3 shrink-0" />
      Forwarded by {by.title || 'your dork'}
    </p>
  )
}
