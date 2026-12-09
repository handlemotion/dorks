import { useId, type CSSProperties } from 'react'
import { DORK_ICON_LABEL, type DorkIconState } from './DorkIcon'

/**
 * A dork's face: a soft glowing orb in grainy gradient colours with a face drawn in clean lines (big round glasses, big eyes, a
 * wide smile tucked under them), white on a dark enough orb. The orb's colours are the dork's own, picked from its id, so the same dork keeps the same face. Its expression is its status:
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

/** Lines are near-black, or white on an orb dark enough to hold white at 3:1 (WCAG's ratio for graphics). */
const DARK_INK = '#140f22'
const LIGHT_INK = '#ffffff'
const STROKE = 3.4

function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
}

/** The face's line colour: white where the orb's middle (its base and crown) is dark enough, else near-black. */
function ink(p: Palette) {
  const l = Math.max(luminance(p.base), luminance(p.top))
  return 1.05 / (l + 0.05) >= 3 ? LIGHT_INK : DARK_INK
}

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

/** How the face sits on the orb, in the 100-unit box. */
type Layout = {
  /** Eye centres and size (an open eye's width and height). */
  eyeX: readonly [number, number]
  eyeY: number
  eye: readonly [number, number]
  /** Round lenses around the eyes, or none. */
  lens?: number
  /** The smile's corners (their height and half the width between them) and how deep it dips. */
  mouthY: number
  mouthW: number
  mouthD: number
}

export type FaceLook = 'big-glasses' | 'no-glasses' | 'glasses'

const LAYOUT: Record<FaceLook, Layout> = {
  // Big round glasses filling the upper face, the smile tucked right under them, wrapping from lens to lens.
  'big-glasses': { eyeX: [30, 70], eyeY: 43, eye: [11, 15], lens: 18, mouthY: 63, mouthW: 22, mouthD: 12 },
  // Just big eyes, the smile close beneath them.
  'no-glasses': { eyeX: [36, 64], eyeY: 42, eye: [12, 17], mouthY: 57, mouthW: 17, mouthD: 11 },
  // The first take: smaller glasses, the smile lower.
  glasses: { eyeX: [33, 67], eyeY: 45, eye: [9, 13], lens: 14, mouthY: 66, mouthW: 21, mouthD: 10 },
}

export const DEFAULT_LOOK: FaceLook = 'big-glasses'

function Mouth({ kind, l, color }: { kind: Expression['mouth']; l: Layout; color: string }) {
  const line = { fill: 'none', stroke: color, strokeWidth: STROKE, strokeLinecap: 'round', strokeLinejoin: 'round' } as const
  const y = l.mouthY
  const arc = (w: number, d: number, dy = 0) => `M${50 - w} ${y + dy} Q50 ${y + dy + 2 * d} ${50 + w} ${y + dy}`
  switch (kind) {
    case 'smile':
      return <path d={arc(l.mouthW, l.mouthD)} {...line} />
    case 'grin': {
      const [a, b, d] = [50 - l.mouthW, 50 + l.mouthW, l.mouthD * 1.7]
      return <path d={`M${a} ${y} Q50 ${y + 3} ${b} ${y} C${b - 2} ${y + d} ${a + 2} ${y + d} ${a} ${y} Z`} fill={DARK_INK} stroke={color} strokeWidth={STROKE} strokeLinejoin="round" />
    }
    case 'focus':
      return <path d={arc(l.mouthW * 0.45, l.mouthD * 0.45, 3)} {...line} />
    case 'o':
      return <ellipse cx="50" cy={y + l.mouthD * 0.6} rx="4.8" ry="6" {...line} />
    case 'calm':
      return <path d={arc(l.mouthW * 0.35, l.mouthD * 0.3, 4)} {...line} />
    case 'frown':
      return <path d={`M${50 - l.mouthW * 0.6} ${y + l.mouthD} Q50 ${y - l.mouthD * 0.2} ${50 + l.mouthW * 0.6} ${y + l.mouthD}`} {...line} />
  }
}

/** Big oval eyes, as HTML boxes so blinking and reading move by transform only. */
function Eyes({ l, wide, blinkDelay, color }: { l: Layout; wide: boolean; blinkDelay: number; color: string }) {
  const [w, h] = wide ? [l.eye[0] * 1.2, l.eye[1] * 1.15] : l.eye
  return (
    <span aria-hidden className="dork-face-eyes absolute inset-0">
      {l.eyeX.map((x) => (
        <span
          key={x}
          className="dork-face-eye absolute rounded-full"
          style={{ left: `${x - w / 2}%`, top: `${l.eyeY - h / 2}%`, width: `${w}%`, height: `${h}%`, backgroundColor: color, animationDelay: `-${blinkDelay}ms` }}
        />
      ))}
    </span>
  )
}

export function DorkFace({ state, seed, size = 40, look = DEFAULT_LOOK, className }: { state: DorkIconState; seed?: string; size?: number; look?: FaceLook; className?: string }) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const p = state === 'error' ? ERROR : palette(seed)
  const face = EXPRESSION[state]
  const l = LAYOUT[look]
  // Asleep, the orb fades to grey, so its lines stay dark.
  const color = state === 'asleep' ? DARK_INK : ink(p)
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
      {face.eyes !== 'closed' && <Eyes l={l} wide={face.eyes === 'wide'} blinkDelay={hash(seed) % 5200} color={color} />}
      <svg aria-hidden viewBox="0 0 100 100" width={size} height={size} style={{ width: size, height: size }} className="absolute inset-0 overflow-visible">
        <g fill="none" stroke={color} strokeWidth={STROKE - 0.4} strokeLinecap="round" strokeLinejoin="round">
          {l.lens !== undefined && (
            <>
              {l.eyeX.map((x) => (
                <circle key={x} cx={x} cy={l.eyeY - 1} r={l.lens} />
              ))}
              <path d={`M${l.eyeX[0] + l.lens} ${l.eyeY - 2} Q50 ${l.eyeY - 6} ${l.eyeX[1] - l.lens} ${l.eyeY - 2}`} />
            </>
          )}
          {face.eyes === 'closed' && l.eyeX.map((x) => <path key={x} d={`M${x - 6} ${l.eyeY} Q${x} ${l.eyeY + 5} ${x + 6} ${l.eyeY}`} />)}
        </g>
        <Mouth kind={face.mouth} l={l} color={color} />
      </svg>
    </span>
  )
}
