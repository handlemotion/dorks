import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { XIcon } from '@dorks/ui/icons'
import { postToHost } from '../phone/transport'

export interface StackEntry {
  id: string
  label?: string
  node: ReactNode
}

/**
 * Phone-only stacked card deck:
 * - Collapsed: renders the latest card on top with physical stacked card edges peeking underneath (no header or dot indicators).
 * - Tap: opens a full-screen frosted-blur scroll overlay (white blur in light mode, dark blur in dark mode) using a FLIP transform
 *   so the top card glides smoothly from its chat position to the top of the scroll view with the remaining cards directly beneath it.
 */
export function PhoneCardStack({ entries }: { entries: StackEntry[] }) {
  const [expanded, setExpanded] = useState(false)
  const [originTop, setOriginTop] = useState<number | null>(null)
  const stackRef = useRef<HTMLDivElement>(null)

  // Show newest card on top, older cards directly underneath.
  const ordered = [...entries].reverse()
  const lead = ordered[0]!
  const behindCount = Math.min(2, ordered.length - 1)

  const open = () => {
    const rect = stackRef.current?.getBoundingClientRect()
    setOriginTop(rect ? rect.top : null)
    postToHost({ kind: 'haptic', style: 'light' })
    postToHost({ kind: 'messageMenu', open: true })
    setExpanded(true)
  }

  const close = () => {
    postToHost({ kind: 'haptic', style: 'selection' })
    setExpanded(false)
    postToHost({ kind: 'messageMenu', open: false })
  }

  useEffect(() => {
    return () => {
      if (expanded) postToHost({ kind: 'messageMenu', open: false })
    }
  }, [expanded])

  return (
    <>
      <div
        ref={stackRef}
        data-testid="card-deck"
        role="button"
        tabIndex={0}
        aria-label={`Open ${entries.length} stacked cards`}
        onClick={open}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            open()
          }
        }}
        className="relative cursor-pointer select-none"
        style={{ paddingBottom: behindCount * 7 }}
      >
        {behindCount >= 2 && <div aria-hidden className="pointer-events-none absolute inset-x-4 bottom-0 h-10 rounded-[24px] border border-border bg-card/80 opacity-65" />}
        {behindCount >= 1 && (
          <div aria-hidden className="pointer-events-none absolute inset-x-2 rounded-[24px] border border-border bg-card/95 opacity-90" style={{ bottom: behindCount >= 2 ? 7 : 0, height: 42 }} />
        )}
        <div className="pointer-events-none relative">{lead.node}</div>
      </div>

      {expanded && createPortal(<ExpandedCardOverlay entries={ordered} originTop={originTop} onClose={close} />, document.body)}
    </>
  )
}

function ExpandedCardOverlay({ entries, originTop, onClose }: { entries: StackEntry[]; originTop: number | null; onClose: () => void }) {
  const [entered, setEntered] = useState(false)
  const firstCardRef = useRef<HTMLDivElement>(null)
  const [deltaY, setDeltaY] = useState(0)

  useLayoutEffect(() => {
    if (originTop !== null && firstCardRef.current) {
      const targetTop = firstCardRef.current.getBoundingClientRect().top
      setDeltaY(originTop - targetTop)
    }
    const raf = requestAnimationFrame(() => setEntered(true))
    return () => cancelAnimationFrame(raf)
  }, [originTop])

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Cards"
      onClick={onClose}
      className="fixed inset-0 z-50 flex flex-col bg-white/80 backdrop-blur-xl transition-opacity duration-300 ease-out dark:bg-black/80"
      style={{ opacity: entered ? 1 : 0 }}
    >
      <div className="flex shrink-0 items-center justify-end px-4 pb-2" style={{ paddingTop: 'calc(var(--phone-top, 56px) - 44px)' }}>
        <button
          type="button"
          aria-label="Close cards"
          onClick={(e) => {
            e.stopPropagation()
            onClose()
          }}
          className="inline-flex size-10 cursor-pointer items-center justify-center rounded-full border border-border bg-card/90 text-foreground"
        >
          <XIcon className="size-4" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto px-4 pb-10" style={{ WebkitOverflowScrolling: 'touch' }} onClick={onClose}>
        <div className="mx-auto flex max-w-xl flex-col gap-3.5" onClick={(e) => e.stopPropagation()}>
          {entries.map((entry, idx) => {
            const isLead = idx === 0
            const transform = entered ? 'translate3d(0, 0, 0) scale(1)' : isLead ? `translate3d(0, ${deltaY}px, 0) scale(1)` : `translate3d(0, ${Math.min(48, 16 + idx * 12)}px, 0) scale(0.96)`
            return (
              <div
                key={entry.id}
                ref={isLead ? firstCardRef : undefined}
                style={{
                  transform,
                  opacity: entered || isLead ? 1 : 0,
                  transition: isLead
                    ? 'transform 340ms cubic-bezier(0.22, 1, 0.36, 1)'
                    : `transform 360ms cubic-bezier(0.22, 1, 0.36, 1) ${Math.min(idx * 45, 160)}ms, opacity 260ms ease-out ${Math.min(idx * 45, 160)}ms`,
                }}
              >
                {entry.node}
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
