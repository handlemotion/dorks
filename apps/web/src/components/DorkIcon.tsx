import { useId } from 'react'
import type { DorkState, FaceState } from '@dorks/shared'
import { DORK_FACE_LABEL } from '@dorks/ui/dork-face'
import { DORKS_MARK_PATH } from '@dorks/ui/logo'

export type DorkIconState = FaceState

export const DORK_ICON_LABEL: Record<DorkIconState, string> = DORK_FACE_LABEL

/** The fill for a state, one flat colour, never a gradient. Grey is the foreground colour (`tone`) at one opacity. */
type Fill = { color: string; opacity?: number; tone: string }

/** Working (moving) and awake (still): a light grey, the foreground colour at one opacity. Also the plain mark (the dork mark). */
const GREY: Fill = { color: 'currentColor', opacity: 0.32, tone: 'text-foreground' }
/** Unread: a finished turn the owner has not opened yet. Blue means only this. */
export const UNREAD_COLOR = '#0e6fff'
const BLUE: Fill = { color: UNREAD_COLOR, tone: '' }
/** Attention: the dork waits on the owner's permission or answer. Yellow means only this. */
export const ATTENTION_COLOR = '#ffb000'
const YELLOW: Fill = { color: ATTENTION_COLOR, tone: '' }

const TONE: Partial<Record<DorkIconState, string>> = { asleep: 'text-muted-foreground/70', error: 'text-destructive' }
const FILL: Partial<Record<DorkIconState, Fill>> = { working: GREY, awake: GREY, unread: BLUE, attention: YELLOW, asking: YELLOW }
/** The states whose flaps move: the agent's turn is running. */
const MOVING: ReadonlySet<DorkIconState> = new Set(['working', 'asking'])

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

/** The mark each lifecycle state shows when nothing else (attention, unread) takes over. */
const BY_STATE: Partial<Record<DorkState, DorkIconState>> = { creating: 'working', waking: 'working', working: 'working', idle: 'awake', sleeping: 'asleep', error: 'error' }

/**
 * The face a dork wears where it is not its live status mark (its Details header, its messages' avatars): its colour as the sidebar
 * ball shows it at rest, red once it failed and grey asleep, never moving (a thread's older messages do not animate).
 */
export function faceRestState(state: DorkState | undefined): DorkIconState {
  const base = (state && BY_STATE[state]) ?? 'awake'
  return base === 'error' || base === 'asleep' ? base : 'awake'
}

/**
 * Maps a dork's lifecycle state (and connection, attention and unread state when relevant) to the icon's visual state. Attention
 * comes first (moving while the turn still runs), then movement; an unread finished turn shows on an awake or sleeping dork alike.
 */
export function dorkIconState(state: DorkState | undefined, opts: { working?: boolean; live?: string; attention?: boolean; unread?: boolean; resizing?: boolean } = {}): DorkIconState {
  const byState = (state && BY_STATE[state]) ?? (opts.working ? 'working' : 'asleep')
  // A box changing size (Grow on Demand) is the turn carrying on: it reads as working, unless the dork failed.
  const base = opts.resizing && byState !== 'error' ? 'working' : byState
  if (opts.attention) return base === 'working' ? 'asking' : 'attention'
  if (opts.live === 'offline' || opts.live === 'connecting') return 'working'
  if (opts.unread && (base === 'awake' || base === 'asleep')) return 'unread'
  return base
}

/**
 * The dork status mark: three stacked lobes, always one flat colour (no gradients).
 * - `working`: light grey with animated flaps. A row also shimmers the chat's title (`title-shimmer` in styles.css).
 * - `asking`: amber with animated flaps: the dork needs the owner's answer while its turn still runs.
 * - `attention`: amber, still: the dork stopped and waits on the owner (computer access, build approval, prompts).
 * - `unread`: blue, still: a finished turn the owner has not opened yet. Opening the chat turns it grey.
 * - `awake`: light grey, still: the turn is over and read, and the dork takes the next message before it sleeps.
 * - `asleep`: the shape's outline only, in muted grey, no fill, still.
 * - `error`: the same shape in destructive red, still.
 * `still` draws the mark without motion and without a status colour, in light grey or `accent` (the dork mark, a subagent).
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
  const animated = !still && MOVING.has(state)
  const { color, opacity, tone } = state === 'working' && accent ? { color: accent, opacity: undefined, tone: '' } : fill(state)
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
