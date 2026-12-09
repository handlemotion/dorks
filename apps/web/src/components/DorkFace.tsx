import { useId, type CSSProperties } from 'react'
import { DORK_ICON_LABEL, type DorkIconState } from './DorkIcon'

/**
 * A dork's face: a soft glowing orb in grainy gradient colours with a face drawn in clean lines (round glasses, big eyes, a wide
 * smile). The orb's colours are the dork's own, picked from its id, so the same dork keeps the same face. Its expression is its status:
 * - `working`: focused, the eyes reading side to side while the orb's colours slowly swirl.
 * - `asking` and `attention`: wide eyes and an open "o", with the amber status dot (moving while the turn still runs).
 * - `unread`: a wide open grin, with the blue status dot.
 * - `awake`: the wide smile, still.
 * - `asleep`: closed eyes and a small smile, the orb faded to grey.
 * - `error`: a frown on a red orb.
 *
 * The orb is one SVG: a base colour, four blurred colour blobs clipped to the circle (a mesh gradient), a rim of light, and film grain
 * (fractal noise, desaturated and soft-light blended, so it textures the colours without shifting them). Only HTML boxes move (the orb
 * turning, the eyes and their blinks), by transform, so the grain filter rasterises once and the compositor runs the loops (styles.css,
 * .dork-face).
 */

type Palette = {
  /** The orb's fill under the blobs. */
  base: string
  /** Blobs at the top, left, right and bottom of the orb. */
  top: string
  left: string
  right: string
  bottom: string
  /** The glow at the orb's edge. */
  rim: string
}

/** Identity colours. None is a flat blue or amber, which mean unread and attention. */
const PALETTES: Palette[] = [
  // Violet: an indigo crown, magenta cheeks, a deep teal chin and a pink rim.
  { base: '#7a3cff', top: '#4b2bff', left: '#f23cff', right: '#f23cff', bottom: '#123c48', rim: '#ff4f9e' },
  // Mint: bright green under a white glow.
  { base: '#5fe07c', top: '#34c95c', left: '#7fea96', right: '#7fea96', bottom: '#c8fbd2', rim: '#ffffff' },
  // Sunset: coral into rose with a warm gold chin.
  { base: '#ff6b5a', top: '#ff3d77', left: '#ff9a4d', right: '#ff5fa8', bottom: '#ffd36b', rim: '#ffe2c4' },
  // Lagoon: aqua into violet.
  { base: '#36d6e6', top: '#2fb4ff', left: '#6ff2d4', right: '#8f6bff', bottom: '#1d5e8f', rim: '#c9fbff' },
  // Lilac: soft lavender with pink cheeks.
  { base: '#b79bff', top: '#8a6bff', left: '#ffb0e4', right: '#ffb0e4', bottom: '#5c3ec9', rim: '#ffffff' },
  // Citrus: lime into emerald.
  { base: '#c4f24a', top: '#ffe14d', left: '#7be86a', right: '#7be86a', bottom: '#14a37a', rim: '#fbffd9' },
]

const ERROR: Palette = { base: '#ff4d4f', top: '#d9183b', left: '#ff7a6b', right: '#ff7a6b', bottom: '#7a1030', rim: '#ffc2c2' }

/** The same id always picks the same colours. */
function hash(seed: string | undefined) {
  let h = 2166136261
  for (const c of seed ?? '') h = Math.imul(h ^ c.charCodeAt(0), 16777619)
  // Mixed so short ids that differ in one letter still land far apart.
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b)
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35)
  return (h ^ (h >>> 16)) >>> 0
}

/** Which of the face colours a dork's id picks. */
export function facePalette(seed: string | undefined) {
  return hash(seed) % PALETTES.length
}

export const FACE_PALETTES = PALETTES.length

function palette(seed: string | undefined): Palette {
  return PALETTES[facePalette(seed)]!
}

const INK = '#140f22'
const STROKE = 3.4

type Expression = { eyes: 'open' | 'wide' | 'closed'; mouth: 'smile' | 'grin' | 'focus' | 'o' | 'calm' | 'frown' }

const EXPRESSION: Record<DorkIconState, Expression> = {
  working: { eyes: 'open', mouth: 'focus' },
  asking: { eyes: 'wide', mouth: 'o' },
  attention: { eyes: 'wide', mouth: 'o' },
  unread: { eyes: 'open', mouth: 'grin' },
  awake: { eyes: 'open', mouth: 'smile' },
  asleep: { eyes: 'closed', mouth: 'calm' },
  error: { eyes: 'open', mouth: 'frown' },
}

/** The states whose face moves: the agent's turn is running. */
const MOVING: ReadonlySet<DorkIconState> = new Set(['working', 'asking'])

/** Lens centres, in the 100-unit box. */
const LENS_Y = 44
const LENS_X = [33, 67] as const
const LENS_R = 14

function Mouth({ kind }: { kind: Expression['mouth'] }) {
  const line = { fill: 'none', stroke: INK, strokeWidth: STROKE, strokeLinecap: 'round', strokeLinejoin: 'round' } as const
  switch (kind) {
    case 'smile':
      return <path d="M29 66 Q50 86 71 66" {...line} />
    case 'grin':
      return <path d="M28 65 Q50 68 72 65 Q69 88 50 88 Q31 88 28 65 Z" fill={INK} stroke={INK} strokeWidth={STROKE} strokeLinejoin="round" />
    case 'focus':
      return <path d="M40 72 Q50 78 60 72" {...line} />
    case 'o':
      return <ellipse cx="50" cy="74" rx="4.8" ry="6" {...line} />
    case 'calm':
      return <path d="M43 72 Q50 76 57 72" {...line} />
    case 'frown':
      return <path d="M37 77 Q50 67 63 77" {...line} />
  }
}

/** Big oval eyes behind the lenses, as HTML boxes so blinking and reading move by transform only. */
function Eyes({ wide, blinkDelay }: { wide: boolean; blinkDelay: number }) {
  const w = wide ? 11 : 9
  const h = wide ? 15 : 13
  return (
    <span aria-hidden className="dork-face-eyes absolute inset-0">
      {LENS_X.map((x) => (
        <span
          key={x}
          className="dork-face-eye absolute rounded-full"
          style={{ left: `${x - w / 2}%`, top: `${LENS_Y + 1 - h / 2}%`, width: `${w}%`, height: `${h}%`, backgroundColor: INK, animationDelay: `-${blinkDelay}ms` }}
        />
      ))}
    </span>
  )
}

export function DorkFace({ state, seed, size = 40, className }: { state: DorkIconState; seed?: string; size?: number; className?: string }) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const p = state === 'error' ? ERROR : palette(seed)
  const face = EXPRESSION[state]
  const moving = MOVING.has(state)
  // Grain about one device pixel across at any size: the noise's frequency is in the 100-unit box's units.
  const grain = Math.min(0.95, (0.85 * size) / 100)
  // The layers are sized inline: rows size their icons (`[&_svg]:size-4`), which would shrink them.
  const ids = { clip: `df-clip-${uid}`, blur: `df-blur-${uid}`, grain: `df-grain-${uid}`, glow: `df-glow-${uid}`, rim: `df-rim-${uid}` }
  const orbStyle: CSSProperties | undefined = state === 'asleep' ? { filter: 'saturate(0.08) brightness(0.92)', opacity: 0.75 } : undefined

  return (
    <span
      role="img"
      aria-label={DORK_ICON_LABEL[state]}
      data-dork-face={state}
      data-moving={moving || undefined}
      className={`dork-face relative inline-block shrink-0 ${className ?? ''}`}
      style={{ width: size, height: size }}
    >
      <span aria-hidden className="dork-face-orb absolute inset-0" style={orbStyle}>
        <svg viewBox="0 0 100 100" width={size} height={size} style={{ width: size, height: size }} className="block overflow-visible">
          <defs>
            <clipPath id={ids.clip}>
              <circle cx="50" cy="50" r="46" />
            </clipPath>
            <filter id={ids.blur} x="-50%" y="-50%" width="200%" height="200%">
              <feGaussianBlur stdDeviation="10" />
            </filter>
            <filter id={ids.glow} x="-50%" y="-50%" width="200%" height="200%">
              <feGaussianBlur stdDeviation="3.2" />
            </filter>
            {/* Film grain: fractal noise, desaturated and flattened toward mid grey, soft-light over the colours, kept inside them. */}
            <filter id={ids.grain} x="0" y="0" width="100%" height="100%" colorInterpolationFilters="sRGB">
              <feTurbulence type="fractalNoise" baseFrequency={grain} numOctaves="3" seed="7" stitchTiles="stitch" result="noise" />
              <feColorMatrix in="noise" type="saturate" values="0" result="mono" />
              <feComponentTransfer in="mono" result="soft">
                <feFuncR type="linear" slope="0.45" intercept="0.275" />
                <feFuncG type="linear" slope="0.45" intercept="0.275" />
                <feFuncB type="linear" slope="0.45" intercept="0.275" />
                <feFuncA type="linear" slope="0" intercept="1" />
              </feComponentTransfer>
              <feBlend in="soft" in2="SourceGraphic" mode="soft-light" result="grained" />
              <feComposite in="grained" in2="SourceGraphic" operator="in" />
            </filter>
            <radialGradient id={ids.rim} cx="50%" cy="50%" r="50%">
              <stop offset="0.68" stopColor={p.rim} stopOpacity="0" />
              <stop offset="0.9" stopColor={p.rim} stopOpacity="0.45" />
              <stop offset="1" stopColor={p.rim} stopOpacity="0.95" />
            </radialGradient>
          </defs>
          {/* The soft bloom just outside the orb's edge. */}
          <circle cx="50" cy="50" r="45" fill={p.rim} opacity="0.45" filter={`url(#${ids.glow})`} />
          <g filter={`url(#${ids.grain})`}>
            <g clipPath={`url(#${ids.clip})`}>
              <rect width="100" height="100" fill={p.base} />
              <g filter={`url(#${ids.blur})`}>
                <ellipse cx="50" cy="20" rx="30" ry="22" fill={p.top} />
                <ellipse cx="8" cy="48" rx="20" ry="26" fill={p.left} />
                <ellipse cx="92" cy="48" rx="20" ry="26" fill={p.right} />
                <ellipse cx="50" cy="90" rx="44" ry="26" fill={p.bottom} />
              </g>
              <circle cx="50" cy="50" r="46" fill={`url(#${ids.rim})`} />
            </g>
          </g>
        </svg>
      </span>
      {/* Each dork blinks on its own beat, so a list of faces never blinks together. */}
      {face.eyes !== 'closed' && <Eyes wide={face.eyes === 'wide'} blinkDelay={hash(seed) % 5200} />}
      <svg aria-hidden viewBox="0 0 100 100" width={size} height={size} style={{ width: size, height: size }} className="absolute inset-0 overflow-visible">
        <g fill="none" stroke={INK} strokeWidth={STROKE - 0.4} strokeLinecap="round" strokeLinejoin="round">
          {LENS_X.map((x) => (
            <circle key={x} cx={x} cy={LENS_Y} r={LENS_R} />
          ))}
          <path d={`M${LENS_X[0] + LENS_R} ${LENS_Y - 1} Q50 ${LENS_Y - 5} ${LENS_X[1] - LENS_R} ${LENS_Y - 1}`} />
          {face.eyes === 'closed' && LENS_X.map((x) => <path key={x} d={`M${x - 6} ${LENS_Y + 1} Q${x} ${LENS_Y + 6} ${x + 6} ${LENS_Y + 1}`} />)}
        </g>
        <Mouth kind={face.mouth} />
      </svg>
    </span>
  )
}
