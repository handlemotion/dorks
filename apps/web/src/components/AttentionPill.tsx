import { useEffect, useMemo, useState, type RefObject } from 'react'
import type { Block } from '@dorks/shared'
import { MessageScrollerButton } from '@dorks/ui/message-scroller'
import { waitsOnOwner } from '../lib/chatWork'
import { usePhoneThread } from '../phone/context'
import { ATTENTION_COLOR } from './DorkIcon'

/** The card drawn for a block (`data-block-id`, see `Waiting` in ChatBlock), once it is drawn. */
export function attentionElement(viewport: HTMLElement, id: string): HTMLElement | undefined {
  const el = viewport.querySelector<HTMLElement>(`[data-block-id="${CSS.escape(id)}"]`)
  return el && el.getBoundingClientRect().height > 0 ? el : undefined
}

/** Scrolls the transcript so the card sits in the middle of the view. */
export function scrollToAttention(viewport: HTMLElement, el: HTMLElement) {
  const view = viewport.getBoundingClientRect()
  const box = el.getBoundingClientRect()
  const top = viewport.scrollTop + box.top - view.top - Math.max(24, (viewport.clientHeight - box.height) / 2)
  viewport.scrollTo({ top: Math.max(0, top), behavior: 'smooth' })
}

/**
 * The block the session waits on and a jump to its card. A card above the drawn window is drawn first (`reveal`), then scrolled to once
 * it is there.
 */
export function useAttention(viewport: RefObject<HTMLElement | null>, blocks: Block[], shown: Block[], reveal: (index: number) => void, waiting: boolean) {
  const target = useMemo(() => blocks.find(waitsOnOwner), [blocks])
  const [seeking, setSeeking] = useState<string>()
  useEffect(() => {
    const root = viewport.current
    const el = seeking && root ? attentionElement(root, seeking) : undefined
    if (!root || !el) return
    setSeeking(undefined)
    scrollToAttention(root, el)
  }, [viewport, seeking, shown])
  const jump = (id: string) => {
    const root = viewport.current
    const el = root ? attentionElement(root, id) : undefined
    if (root && el) return scrollToAttention(root, el)
    reveal(blocks.findIndex((b) => b.id === id))
    setSeeking(id)
  }
  return { id: target?.id, waiting: waiting || !!target, jump }
}

/** Whether the card for `id` is out of view: not drawn yet (above the drawn window) or scrolled away. */
function useOffScreen(viewport: RefObject<HTMLElement | null>, id: string | undefined, revision: unknown): boolean {
  const [off, setOff] = useState(false)
  useEffect(() => {
    const root = viewport.current
    if (!id || !root) return setOff(false)
    const el = attentionElement(root, id)
    if (!el) return setOff(true)
    // A floating composer covers the bottom of the viewport: a card under it is not in view.
    const covered = Number.parseFloat(getComputedStyle(root).getPropertyValue('--composer-h')) || 0
    const observer = new IntersectionObserver((seen) => setOff(!seen.some((e) => e.isIntersecting)), { root, threshold: 0, rootMargin: `0px 0px -${covered}px 0px` })
    observer.observe(el)
    return () => observer.disconnect()
  }, [viewport, id, revision])
  return off
}

/**
 * A small pill floating over the bottom of the transcript while the agent waits on the owner and what it asked for is out of view:
 * "Needs action", with the yellow of the sidebar's attention icon. Clicking it scrolls to the request. It draws the transcript's
 * scroll-to-end button too, lifted above the pill while both show.
 */
export function AttentionPill({
  viewport,
  id,
  revision,
  onJump,
}: {
  viewport: RefObject<HTMLElement | null>
  /** The oldest block waiting for the owner. */
  id: string | undefined
  /** Changes when the drawn transcript does, so the card is looked for again. */
  revision: unknown
  onJump: (id: string) => void
}) {
  const phone = usePhoneThread()
  const shown = useOffScreen(viewport, id, revision)
  const nativeJump = phone && !viewport.current?.closest('[data-details-panel]')
  return (
    <>
      {/* Above the pill while both show. Hidden on the phone's main chat, which uses the native Liquid Glass button. */}
      {!nativeJump && (
        <MessageScrollerButton className={shown ? 'data-[direction=end]:bottom-[calc(var(--composer-h,0px)+3.25rem)]' : 'data-[direction=end]:bottom-[calc(var(--composer-h,0px)+1rem)]'} />
      )}
      <button
        type="button"
        data-testid="attention-pill"
        data-attention-pill
        data-active={shown}
        aria-hidden={!shown}
        tabIndex={shown ? 0 : -1}
        onClick={() => id && onJump(id)}
        className="absolute bottom-[calc(var(--composer-h,0px)+1rem)] left-1/2 z-20 inline-flex h-7 -translate-x-1/2 cursor-pointer items-center gap-1.5 rounded-full border border-surface-line bg-surface px-3 text-xs font-medium text-foreground outline-none transition-[translate,scale,opacity] duration-200 hover:bg-muted focus-visible:ring-1 focus-visible:ring-ring data-[active=false]:pointer-events-none data-[active=false]:translate-y-full data-[active=false]:scale-95 data-[active=false]:opacity-0 dark:border-border motion-reduce:transition-none"
      >
        <span aria-hidden className="size-1.5 rounded-full" style={{ backgroundColor: ATTENTION_COLOR }} />
        Needs action
      </button>
    </>
  )
}
