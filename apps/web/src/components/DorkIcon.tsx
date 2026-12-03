import { useId } from 'react'
import type { DorkState } from '@dorks/shared'
import { cn } from '@dorks/ui/cn'
import { DORKS_MARK_PATH } from '@dorks/ui/logo'

export type DorkIconState = 'working' | 'awake' | 'asleep' | 'attention' | 'error'

export const DORK_ICON_LABEL: Record<DorkIconState, string> = { attention: 'Needs attention', working: 'Working…', awake: 'Waiting for you', error: 'Error', asleep: 'Asleep' }

/** The fill for a state, one flat colour, never a gradient. Grey is the foreground colour (`tone`) at one opacity. */
type Fill = { color: string; opacity?: number; tone: string }

/** The still mark with no status (the nerd mark in the mode menu): a light grey, the foreground colour at one opacity. */
const GREY: Fill = { color: 'currentColor', opacity: 0.32, tone: 'text-foreground' }
/** The working mark uses a brighter blue. */
export const WORKING_COLOR = '#0e6fff'
const BLUE: Fill = { color: WORKING_COLOR, tone: '' }
/** Waiting on the owner: their permission or answer (attention), or their next message (awake). */
export const ATTENTION_COLOR = '#ffb000'
const YELLOW: Fill = { color: ATTENTION_COLOR, tone: '' }

const TONE: Partial<Record<DorkIconState, string>> = { asleep: 'text-muted-foreground/70', error: 'text-destructive' }
const FILL: Partial<Record<DorkIconState, Fill>> = { working: BLUE, awake: YELLOW, attention: YELLOW }

function fill(state: DorkIconState): Fill {
  return FILL[state] ?? { color: 'currentColor', tone: TONE[state] ?? '' }
}

/** Asleep: the shape's outline, an inside stroke about 0.9px wide at any size (twice that width, clipped to the shape). */
function DorkOutline({ id, size }: { id: string; size: number }) {
  return (
    <>
      <defs>
        <clipPath id={id}>
          <path d={DORKS_MARK_PATH} />
        </clipPath>
      </defs>
      <path d={DORKS_MARK_PATH} fill="none" stroke="currentColor" strokeWidth={(1.8 * 206.186) / size} clipPath={`url(#${id})`} />
    </>
  )
}

/**
 * Maps a dork's lifecycle state (and connection and attention state when relevant) to the icon's visual state. Attention comes
 * first, then movement. Unread is not a state of the mark: rows show it as an `UnreadDot` at their end.
 */
export function dorkIconState(state: DorkState | undefined, opts?: { working?: boolean; live?: string; attention?: boolean }): DorkIconState {
  if (opts?.attention) return 'attention'
  if (opts?.live === 'offline' || opts?.live === 'connecting') return 'working'
  switch (state) {
    case 'creating':
    case 'waking':
    case 'working':
      return 'working'
    case 'idle':
      return 'awake'
    case 'sleeping':
      return 'asleep'
    case 'error':
      return 'error'
    default:
      return opts?.working ? 'working' : 'asleep'
  }
}

/**
 * The dork status mark: three stacked lobes, always one flat colour (no gradients).
 * - `working`: flat blue with animated flaps. Blue means only this.
 * - `attention`: flat amber with animated flaps when waiting on the owner (computer access, build approval, prompts).
 * - `awake`: flat amber, still: the turn is over and the dork waits for the next message before it sleeps. Yellow means the
 *   dork waits on the owner; the flaps tell an answer it needs from a message it would take.
 * - `asleep`: the shape's outline only, in muted grey, no fill, still.
 * - `error`: the same shape in destructive red, still.
 * `still` draws the mark without motion and without a status colour, in light grey or `accent` (the nerd mark, a subagent).
 */
export function DorkIcon({
  state,
  size = 14,
  label,
  className,
  still,
  accent,
}: {
  state: DorkIconState
  /** No motion and no status colour: the plain mark (grey, or `accent`). */
  still?: boolean
  /** Identity color for a working subagent. */
  accent?: string
  /** Rendered edge length in px. */
  size?: number
  /** Accessible label. Omit when decorative (sets `aria-hidden`). */
  label?: string
  className?: string
}) {
  const uid = useId().replace(/:/g, '')
  const animated = !still && (state === 'working' || state === 'attention')
  const { color, opacity, tone } = state === 'working' && accent ? { color: accent, opacity: undefined, tone: '' } : still && state === 'working' ? GREY : fill(state)
  const a11y = { 'data-dork-icon': state, role: label ? 'img' : undefined, 'aria-label': label, 'aria-hidden': label ? undefined : true } as const

  if (animated) {
    // Four HTML ellipses moved only by transform and opacity, so the compositor runs the loop off the main thread. The same flaps
    // drawn inside an SVG mask repaint and lay out the page on every frame (styles.css, .dork-flaps).
    return (
      <span {...a11y} className={`dork-flaps shrink-0 ${tone} ${className ?? ''}`} style={{ width: size, height: size, opacity, color: color === 'currentColor' ? undefined : color }}>
        <span className="dork-flap dork-flap-1" />
        <span className="dork-flap dork-flap-2" />
        <span className="dork-flap dork-flap-3" />
        <span className="dork-flap dork-flap-4" />
      </span>
    )
  }

  return (
    <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="-3.093 -3.093 206.186 206.186" width={size} height={size} {...a11y} className={`shrink-0 ${tone} ${className ?? ''}`}>
      {state === 'asleep' ? <DorkOutline id={`dork-clip-${uid}`} size={size} /> : <path d={DORKS_MARK_PATH} fill={color} fillOpacity={opacity} />}
    </svg>
  )
}

/**
 * A finished turn the owner has not opened yet: a small dot at the end of a chat's row, beside its pull requests. Unread is not a
 * colour of the status mark, so a chat that waits and one that works never read alike.
 */
export function UnreadDot({ className }: { className?: string }) {
  return <span role="img" aria-label="Unread" data-unread className={cn('size-1.5 shrink-0 rounded-full bg-foreground', className)} />
}
