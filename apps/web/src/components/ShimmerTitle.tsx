import type { CSSProperties } from 'react'

/** The length of one iteration of `title-shimmer-band` (styles.css): eight sweeps. */
const CYCLE_MS = 12_800

/**
 * A chat's title, which shimmers while the chat works (`title-shimmer` in styles.css): a light band sweeps across it, drawn by a copy of
 * the words that only the compositor moves. Each title starts at its own point in the sweep, from the chat's id, so the working rows of
 * a list do not pulse together, and a title scrolled out of view holds still (`data-offscreen`).
 */
export function ShimmerTitle({ id, text, working, className = '', title }: { id: string; text: string; working: boolean; className?: string; title?: string }) {
  if (!working) {
    return (
      <span className={className} title={title}>
        {text}
      </span>
    )
  }
  return (
    <span ref={watchOffscreen} style={{ '--shimmer-delay': `-${phase(id)}ms` } as CSSProperties} className={`title-shimmer ${className}`} title={title}>
      {text}
      <span aria-hidden className="title-shimmer-band">
        <span>{text}</span>
      </span>
    </span>
  )
}

/**
 * A status line while its work moves (`status-shimmer` in styles.css): the same band as a title's, in the status line's greys, one sweep
 * every 2.4 s. The copy takes the line's wrapping and ellipsis, so the line may truncate or wrap.
 */
export function ShimmerStatus({ text, className = '' }: { text: string; className?: string }) {
  return (
    <span ref={watchOffscreen} className={`status-shimmer ${className}`}>
      {text}
      <span aria-hidden className="status-shimmer-band">
        <span>{text}</span>
      </span>
    </span>
  )
}

function phase(id: string) {
  let h = 0
  for (let i = 0; i < id.length; i++) h = (Math.imul(h, 31) + id.charCodeAt(i)) | 0
  return Math.abs(h) % CYCLE_MS
}

let observer: IntersectionObserver | undefined

function watchOffscreen(el: HTMLElement | null) {
  if (!el || typeof IntersectionObserver === 'undefined') return undefined
  observer ??= new IntersectionObserver((entries) => {
    for (const entry of entries) entry.target.toggleAttribute('data-offscreen', !entry.isIntersecting)
  })
  observer.observe(el)
  return () => observer?.unobserve(el)
}
