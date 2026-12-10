import { useId } from 'react'
import { faceDrawing, faceHash, faceRound as n, type FaceDrawing, type FaceMood, type FacePaletteColours, type FaceTraits, type FaceTurn } from '@dorks/shared'
import { DORK_ICON_LABEL, type DorkIconState } from './DorkIcon'

// The face's colours, traits, codes and geometry live in @dorks/shared (face.ts), shared with the phone's DorkFace.
export { FACE_MOODS, FACE_PALETTES, faceCode, facePalette, faceTraits, PALETTE_CODES, PALETTE_NAMES, parseFaceCode, sentBubble } from '@dorks/shared'
export type { FaceMood, FaceTraits, FaceTurn } from '@dorks/shared'

/**
 * A dork's face: a soft glowing orb in grainy gradient colours with a face drawn in clean lines (big eyes, a round smile curving up
 * around them), white on a dark enough orb. Each dork has its own face, fixed by its id (`faceTraits`): its colours, glasses or
 * none, eyes close or apart, small or big, and a resting mood (`FaceMood`), which it may change. Its status shows on the orb:
 * - `working`: the whole face sways side to side and tilts, as if reading, while the orb's colours slowly swirl.
 * - `asleep`: every dork gets the same sleeping face (`SLEEPING`), eyes closed and looking down, on a plain grey orb.
 * - `error`: the orb turns red.
 * Colour is the dork's own; grey (asleep) and red (error) are the only colours that mean a status. Unread and attention show in its
 * row (ChatList), not on the face. In dark mode the orb's edge glows; in light mode it deepens into the orb's own colour.
 *
 * A worker (a session a dork started) wears `fill="none"`: the same face, from the same seed, with no orb under it, drawn in the page's
 * muted text colour (destructive on error) so it reads on any surface in light and dark. With no orb to size it, its lines are
 * fitted to its box (`fitBare`): scaled up to fill it and centred, so every face, asleep too, has the same visual size and sits on
 * its row's centre and left edge. Its lines are about 1.2px at least, where an orb's colour would have carried them.
 *
 * The orb is one SVG: a base colour, four blurred colour blobs clipped to the circle (a mesh gradient), a rim of light, and film grain
 * (fractal noise, desaturated and soft-light blended, so it textures the colours without shifting them). Every layer is opaque, so a
 * row's hover fill never shows through. Only HTML boxes move (the orb turning, the face swaying, the eyes blinking), by transform, so the grain filter rasterises once and the compositor runs the loops (styles.css,
 * .dork-face).
 */

/** A bare face's colour by status: muted, destructive on error. */
const BARE_TONE: Partial<Record<DorkIconState, string>> = { error: 'text-destructive' }

const bareTone = (state: DorkIconState) => BARE_TONE[state] ?? 'text-muted-foreground'

/**
 * Big oval eyes (`faceDrawing`'s `openEyes`, already wrapped onto the ball), as HTML boxes so blinking and reading move by transform
 * only.
 */
function Eyes({ eyes, blink, color }: { eyes: FaceDrawing['openEyes']; blink: number; color: string }) {
  // A blink every 7 to 10 seconds, at a point of its own in the cycle.
  const every = 7000 + (blink % 3000)
  return (
    <span aria-hidden className="absolute inset-0">
      {eyes.map(({ x, cx, cy, w, h, tilt }) => (
        <span key={x} className="absolute" style={{ left: `${cx - w / 2}%`, top: `${cy - h / 2}%`, width: `${w}%`, height: `${h}%`, transform: tilt ? `rotate(${n(tilt)}deg)` : undefined }}>
          <span className="dork-face-eye absolute inset-0 rounded-full" style={{ backgroundColor: color, animationDuration: `${every}ms`, animationDelay: `-${blink % every}ms` }} />
        </span>
      ))}
    </span>
  )
}

/** The mouth: an open grin is filled (`fill`), every other mouth is a line. */
function Mouth({ mouth, color, stroke }: { mouth: FaceDrawing['mouth']; color: string; stroke: number }) {
  if (mouth.fill) return <path d={mouth.d} fill={mouth.fill} stroke={color} strokeWidth={stroke} strokeLinejoin="round" />
  return <path d={mouth.d} fill="none" stroke={color} strokeWidth={stroke} strokeLinecap="round" strokeLinejoin="round" />
}

/** The box the face is drawn in: bare, fitted to its box (`fitBareFace`); else, with `subsurface`, sunk a little under the orb. */
function faceBox(fit: FaceDrawing['fit'], subsurface: boolean | undefined, size: number): React.CSSProperties | undefined {
  if (fit) return { transform: `translate(${n(50 - fit.cx)}%, ${n(50 - fit.cy)}%) scale(${n(fit.scale)})`, transformOrigin: `${n(fit.cx)}% ${n(fit.cy)}%` }
  return subsurface ? { opacity: 0.86, filter: `blur(${size * 0.003}px)` } : undefined
}

type OrbIds = { clip: string; blur: string; grain: string; glow: string; rim: string; edge: string }

/** The orb: a base colour, four blurred colour blobs, a rim of light and film grain, in one SVG. */
function Orb({ ids, p, edge, bloom, grain, size, asleep }: { ids: OrbIds; p: FacePaletteColours; edge: string; bloom: boolean; grain: number; size: number; asleep: boolean }) {
  return (
    <>
      <span aria-hidden className={`dork-face-orb absolute inset-0 ${asleep ? 'dark:brightness-75' : ''}`}>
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
            {/* Light: the edge deepens into the orb's own colour, so it stands out from a light page. */}
            <radialGradient id={ids.edge} cx="50%" cy="50%" r="50%">
              <stop offset="0.8" stopColor={edge} stopOpacity="0" />
              <stop offset="1" stopColor={edge} stopOpacity="0.4" />
            </radialGradient>
            {/* Dark: the edge glows, in a light tint of its colours. */}
            <radialGradient id={ids.rim} cx="50%" cy="50%" r="50%">
              <stop offset="0.68" stopColor={p.rim} stopOpacity="0" />
              <stop offset="0.9" stopColor={p.rim} stopOpacity="0.45" />
              <stop offset="1" stopColor={p.rim} stopOpacity="0.95" />
            </radialGradient>
          </defs>
          {/* Dark: a soft bloom just outside the orb's edge. */}
          {bloom && <circle cx="50" cy="50" r="45" fill={p.rim} opacity="0.45" filter={`url(#${ids.glow})`} className="hidden dark:inline" />}
          <g filter={`url(#${ids.grain})`}>
            <g clipPath={`url(#${ids.clip})`}>
              <rect width="100" height="100" fill={p.base} />
              <g filter={`url(#${ids.blur})`}>
                <ellipse cx="50" cy="20" rx="30" ry="22" fill={p.top} />
                <ellipse cx="8" cy="48" rx="20" ry="26" fill={p.left} />
                <ellipse cx="92" cy="48" rx="20" ry="26" fill={p.right} />
                <ellipse cx="50" cy="90" rx="44" ry="26" fill={p.bottom} />
              </g>
              <circle cx="50" cy="50" r="46" fill={`url(#${ids.rim})`} className="hidden dark:inline" />
              <g className="dark:hidden">
                <circle cx="50" cy="50" r="46" fill={`url(#${ids.edge})`} />
                {/* A crisp line at the edge (half of it, inside the clip). */}
                <circle cx="50" cy="50" r="46" fill="none" stroke={edge} strokeOpacity="0.7" strokeWidth="3" />
              </g>
            </g>
          </g>
        </svg>
      </span>
    </>
  )
}

export function DorkFace({
  state,
  mood,
  seed,
  traits: fixed,
  lookUp,
  turn,
  fill = 'ball',
  label,
  bloom = true,
  ink: inkOf,
  subsurface,
  size = 40,
  className,
}: {
  state: DorkIconState
  /** How it feels now, its own choice; without one, its resting mood. Asleep, its eyes close whatever it feels. */
  mood?: FaceMood
  /** The dork's id: the same id always draws the same face. */
  seed?: string
  /** Fixes some of the face's traits instead of reading them from `seed` (the app icon's face). */
  traits?: Partial<FaceTraits>
  /** Tilts the ball back so the face looks up, 0 to 1 (the app icon, peeking from below). */
  lookUp?: number
  /** Which way the face looks, over its mood's own turn. */
  turn?: Partial<FaceTurn>
  /** `ball`: the face on its orb. `none`: the face alone, no orb, in the muted text colour (a worker's mark). */
  fill?: 'ball' | 'none'
  /** Accessible label; without one, the state's (DORK_ICON_LABEL). */
  label?: string
  /** In dark mode, the soft light just outside the orb's edge. Off, the glow stays inside the orb (the app icon). */
  bloom?: boolean
  /** Forces white or dark lines (the app icon); without it, whichever the orb holds best. */
  ink?: 'light' | 'dark'
  /** Sinks the face a little under the orb's surface: slightly see-through and softened, over a blurred glow of itself (the app icon). */
  subsurface?: boolean
  size?: number
  className?: string
}) {
  const asleep = state === 'asleep'
  const bare = fill === 'none'
  const d = faceDrawing({ state, seed, traits: fixed, mood, turn, lookUp, fill, ink: inkOf, size })
  const p = d.palette
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  // Fine grain on small faces (about a pixel), a little coarser on big ones (about two), so it still shows once an icon is scaled down.
  const grain = (Math.max(0.475, 0.85 * Math.min(1, 112 / size)) * size) / 100
  // The layers are sized inline: rows size their icons (`[&_svg]:size-4`), which would shrink them.
  const ids = { clip: `df-clip-${uid}`, blur: `df-blur-${uid}`, grain: `df-grain-${uid}`, glow: `df-glow-${uid}`, rim: `df-rim-${uid}`, edge: `df-edge-${uid}` }

  // The face, wrapped onto the ball and turned (`faceSphere`).
  const face = (
    <>
      {/* Each dork blinks on its own beat, so a list of faces never blinks together. */}
      {d.eyes !== 'closed' && <Eyes eyes={d.openEyes} blink={faceHash(seed)} color={d.line} />}
      <svg aria-hidden viewBox="0 0 100 100" width={size} height={size} style={{ width: size, height: size }} className="absolute inset-0 overflow-visible">
        <g fill="none" stroke={d.line} strokeWidth={d.lineWidth} strokeLinecap="round" strokeLinejoin="round">
          {d.lenses.map((path, i) => (
            <path key={i} d={path} />
          ))}
          {d.closedEyes.map((path, i) => (
            <path key={i} d={path} />
          ))}
        </g>
        <Mouth mouth={d.mouth} color={d.line} stroke={d.stroke} />
      </svg>
    </>
  )

  return (
    <span
      role="img"
      aria-label={label ?? DORK_ICON_LABEL[state]}
      data-dork-face={state}
      data-fill={bare ? 'none' : undefined}
      data-moving={d.moving || undefined}
      className={`dork-face relative inline-block shrink-0 ${bare ? bareTone(state) : ''} ${className ?? ''}`}
      style={{ width: size, height: size }}
    >
      {!bare && <Orb ids={ids} p={p} edge={d.edge} bloom={bloom} grain={grain} size={size} asleep={asleep} />}
      {/* The face sways and tilts as one while the dork works (styles.css). */}
      <span aria-hidden className="dork-face-look absolute inset-0">
        {subsurface && (
          <span className="absolute inset-0" style={{ opacity: 0.5, filter: `blur(${size * 0.02}px)` }}>
            {face}
          </span>
        )}
        <span className="absolute inset-0" style={faceBox(d.fit, subsurface, size)}>
          {face}
        </span>
      </span>
    </span>
  )
}

/**
 * A worker's mark: its face alone, no orb (`fill="none"`), from its own id like a dork's, in muted text colour. It moves while the
 * worker's turn runs and rests asleep or red as the dork's does; a worker that needs the owner or has unread work shows that in its
 * row's words, as a dork's row does. `size` is the box; the face sits inside it.
 */
export function WorkerFace({ state, id, size = 24, label, className }: { state: DorkIconState; id: string; size?: number; label?: string; className?: string }) {
  return <DorkFace fill="none" state={state} seed={id} size={size} label={label} className={className} />
}
