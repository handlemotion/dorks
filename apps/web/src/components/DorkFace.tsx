import { useId } from 'react'
import { DORK_ICON_LABEL, type DorkIconState } from './DorkIcon'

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
  /** Your bubbles in this dork's thread: a deep shade of its colours that holds white text at 10:1 or better. */
  sent: string
}

/** Identity colours. None is a flat blue or amber, which mean unread and attention. */
const PALETTES: Palette[] = [
  // Violet: an indigo crown, magenta cheeks, a deep teal chin and a pink rim.
  { base: '#7a3cff', top: '#4b2bff', left: '#f23cff', right: '#f23cff', bottom: '#123c48', rim: '#ff4f9e', sent: '#4c259e' },
  // Mint: bright green under a white glow.
  { base: '#5fe07c', top: '#34c95c', left: '#7fea96', right: '#7fea96', bottom: '#c8fbd2', rim: '#ffffff', sent: '#1e4828' },
  // Sunset: coral into rose with a warm gold chin.
  { base: '#ff6b5a', top: '#ff3d77', left: '#ff9a4d', right: '#ff5fa8', bottom: '#ffd36b', rim: '#ffe2c4', sent: '#7a1d39' },
  // Lagoon: aqua into violet.
  { base: '#36d6e6', top: '#2fb4ff', left: '#6ff2d4', right: '#8f6bff', bottom: '#1d5e8f', rim: '#c9fbff', sent: '#124461' },
  // Lilac: soft lavender with pink cheeks.
  { base: '#b79bff', top: '#8a6bff', left: '#ffb0e4', right: '#ffb0e4', bottom: '#5c3ec9', rim: '#ffffff', sent: '#45357f' },
  // Citrus: lime into emerald.
  { base: '#c4f24a', top: '#ffe14d', left: '#7be86a', right: '#7be86a', bottom: '#14a37a', rim: '#fbffd9', sent: '#094b38' },
]

const ERROR: Palette = { base: '#ff4d4f', top: '#d9183b', left: '#ff7a6b', right: '#ff7a6b', bottom: '#7a1030', rim: '#ffc2c2', sent: '#7a1030' }
/** Asleep: a plain grey orb, the same for every dork. */
const ASLEEP: Palette = { base: '#a3a3ab', top: '#8e8e97', left: '#b8b8bf', right: '#b8b8bf', bottom: '#6e6e78', rim: '#dcdce1', sent: '#3a3a42' }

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

/** The fill of your bubbles in a dork's thread: its colour, deep enough for white text. */
export function sentBubble(seed: string | undefined) {
  return PALETTES[facePalette(seed)]!.sent
}

/** Lines are near-black, or white on an orb dark enough to hold white at 3:1 (WCAG's ratio for graphics). */
const DARK_INK = '#140f22'
const LIGHT_INK = '#ffffff'
const STROKE = 3.4

/** `hex` darkened toward black by `amount` (0 to 1). */
function shade(hex: string, amount: number) {
  const c = [1, 3, 5].map((i) => Math.round(parseInt(hex.slice(i, i + 2), 16) * (1 - amount)))
  return `#${c.map((v) => v.toString(16).padStart(2, '0')).join('')}`
}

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

/** The face's lines: dark while asleep (the orb fades to grey), the colour asked for, or whichever the orb holds best. */
function lineColor(state: DorkIconState, p: Palette, asked?: 'light' | 'dark') {
  if (state === 'asleep') return DARK_INK
  if (asked) return asked === 'light' ? LIGHT_INK : DARK_INK
  return ink(p)
}

/** How the dork feels: its own choice, apart from its status. The status shows on the orb (motion, grey asleep, red on error) and
 * in the dot beside it (unread, attention). */
export type FaceMood = 'happy' | 'delighted' | 'focused' | 'surprised' | 'calm' | 'sad'

export const FACE_MOODS: FaceMood[] = ['happy', 'delighted', 'focused', 'surprised', 'calm', 'sad']

/** Whether the face moves. A worker's face also moves while it asks the owner (`asking`: its turn still runs), as its old mark did. */
const isMoving = (state: DorkIconState, bare: boolean) => MOVING.has(state) || (bare && state === 'asking')

/** How much of its box a bare face's lines fill (the rest is a margin for the line's width), and the most a small face is scaled up. */
const BARE_FILL = 90
const BARE_MAX_SCALE = 2.2
/** A bare face with no ink to measure is drawn this much larger than it sits on the orb. */
const BARE_SCALE = 1.45

/** Where a bare face sits in its box: scaled about `(cx, cy)` by `scale`, then moved so that point is the box's middle. */
type Fit = { scale: number; cx: number; cy: number }

/**
 * A bare face has no orb to give it a size, so its lines are fitted to the box: scaled up until they fill it (to the longer side;
 * never past BARE_MAX_SCALE) and centred on it both ways, whatever its glasses, spacing, mood or turn, and asleep as awake. A row's
 * face then centres on its text, and its left edge is the row's own, with no inset and nothing spilling out of the box.
 */
function fitBare(box: ReturnType<typeof inkBox>): Fit {
  if (!box) return { scale: BARE_SCALE, cx: 50, cy: 46 }
  const [w, h] = [Math.max(box.x1 - box.x0, 1), Math.max(box.y1 - box.y0, 1)]
  return { scale: Math.min(BARE_FILL / w, BARE_FILL / h, BARE_MAX_SCALE), cx: (box.x0 + box.x1) / 2, cy: (box.y0 + box.y1) / 2 }
}

/** A bare face's colour by status: muted, destructive on error. */
const BARE_TONE: Partial<Record<DorkIconState, string>> = { error: 'text-destructive' }

/** The states whose face moves: the agent's turn is running. */
const MOVING: ReadonlySet<DorkIconState> = new Set(['working'])

/** How the face sits on the orb, in the 100-unit box. */
type Layout = {
  /** Eye centres and size (an open eye's width and height). */
  eyeX: readonly [number, number]
  eyeY: number
  eye: readonly [number, number]
  /** Round lenses around the eyes, or none. */
  lens?: number
  /** The smile is an arc of a circle centred between the eyes, `smile` units across, its ends `sweep` degrees either side of its
   * lowest point, so it curves up around the eyes. */
  smileY: number
  smile: number
  sweep: number
}

/** A dork's own face, fixed by its id: its colours, whether it wears glasses, how close its eyes sit, how big they are, its mood. */
export type FaceTraits = { palette: number; glasses: 'none' | 'round' | 'big'; gap: 'tight' | 'close' | 'mid' | 'wide' | 'sides'; eyes: 'small' | 'mid' | 'big'; mood: FaceMood }

const GLASSES = ['none', 'round', 'round', 'big', 'big'] as const
const GAPS = ['close', 'mid', 'mid', 'wide'] as const
/** Bare faces also come in two exaggerated shapes: eyes high and tight over a lower smile, or out on the sides with the smile between. */
const BARE_GAPS = ['tight', 'close', 'mid', 'mid', 'wide', 'sides'] as const
const EYES = ['small', 'mid', 'mid', 'big'] as const
/** Resting moods, the happy ones more often. Sad is a choice, never a resting face. */
const RESTING: FaceMood[] = ['happy', 'happy', 'happy', 'delighted', 'delighted', 'calm', 'focused', 'surprised']

/** A dork's face from its id; each trait from its own hash, so they vary apart. */
export function faceTraits(seed: string | undefined): FaceTraits {
  const pick = <T,>(list: readonly T[], salt: string) => list[hash(`${seed ?? ''}:${salt}`) % list.length]!
  const glasses = pick(GLASSES, 'glasses')
  return { palette: facePalette(seed), glasses, gap: pick(glasses === 'none' ? BARE_GAPS : GAPS, 'gap'), eyes: pick(EYES, 'eyes'), mood: pick(RESTING, 'mood') }
}

/**
 * A face's code, to name and sort faces: the palette's letter, three digits for glasses (0 none, 1 round, 2 big), eye spacing (0 tight,
 * 1 close, 2 mid, 3 wide, 4 on the sides) and eye size (1 small, 2 mid, 3 big), then the mood's letter. `I-022-H` is lilac, no glasses, mid spacing, mid eyes,
 * happy: the app icon's face.
 */
export const PALETTE_CODES = ['V', 'M', 'S', 'L', 'I', 'C'] as const
/** The palettes' names, in code order: Violet, Mint, Sunset, Lagoon, Iris (lilac), Citrus. */
export const PALETTE_NAMES = ['Violet', 'Mint', 'Sunset', 'Lagoon', 'Iris', 'Citrus'] as const
const GLASSES_CODES = { none: '0', round: '1', big: '2' } as const
const GAP_CODES = { tight: '0', close: '1', mid: '2', wide: '3', sides: '4' } as const
const EYE_CODES = { small: '1', mid: '2', big: '3' } as const
const MOOD_CODES: Record<FaceMood, string> = { happy: 'H', delighted: 'D', focused: 'F', surprised: 'O', calm: 'C', sad: 'S' }

export function faceCode(t: FaceTraits) {
  return `${PALETTE_CODES[t.palette]}-${GLASSES_CODES[t.glasses]}${GAP_CODES[t.gap]}${EYE_CODES[t.eyes]}-${MOOD_CODES[t.mood]}`
}

const keyOf = <T extends string>(codes: Record<T, string>, c: string | undefined) => (Object.keys(codes) as T[]).find((k) => codes[k] === c)

/** The traits a code names (`I-022-H`), or undefined for a code that names none. */
export function parseFaceCode(code: string): FaceTraits | undefined {
  const m = /^([A-Z])-(\d)(\d)(\d)-([A-Z])$/.exec(code.trim().toUpperCase())
  if (!m) return undefined
  const palette = PALETTE_CODES.indexOf(m[1] as (typeof PALETTE_CODES)[number])
  const [glasses, gap, eyes, mood] = [keyOf(GLASSES_CODES, m[2]), keyOf(GAP_CODES, m[3]), keyOf(EYE_CODES, m[4]), keyOf(MOOD_CODES, m[5])]
  return palette >= 0 && glasses && gap && eyes && mood ? { palette, glasses, gap, eyes, mood } : undefined
}

/** Half the distance between the eyes, by glasses (big lenses push them apart) and spacing. Behind glasses, tight and sides fall back
 * to close and wide. */
const HALF_GAP = {
  none: { tight: 9, close: 11, mid: 14, wide: 17, sides: 24 },
  round: { tight: 13, close: 13, mid: 16, wide: 18, sides: 18 },
  big: { tight: 18, close: 18, mid: 19, wide: 20, sides: 20 },
} as const
const EYE_SIZE = { small: [8, 11], mid: [10, 14], big: [12, 17] } as const

function layoutOf(t: FaceTraits): Layout {
  const g = HALF_GAP[t.glasses][t.gap]
  // Lenses meet at the bridge: as wide as the gap allows, never so wide they leave the orb.
  const lens = t.glasses === 'none' ? undefined : t.glasses === 'big' ? Math.min(g - 1.5, 18.5) : Math.min(g - 2.5, 14)
  // Bare eyes are never small: alone on the orb, small ones read as a blank face.
  const [w, h] = lens ? ([Math.min(EYE_SIZE[t.eyes][0], lens * 0.7), Math.min(EYE_SIZE[t.eyes][1], lens * 1.05)] as const) : EYE_SIZE[t.eyes === 'small' ? 'mid' : t.eyes]
  const eyeX = [50 - g, 50 + g] as const
  const shape = lens ? undefined : t.gap
  // A little above the middle: a face set high on the ball reads cleaner. Tight eyes sit higher still; eyes on the sides, lower.
  const eyeY = lens ? 39 : shape === 'tight' ? 33 : shape === 'sides' ? 41 : 37
  // Eyes on the sides: a small smile between them, at their height.
  if (shape === 'sides') return { eyeX, eyeY, eye: [w, h], smileY: eyeY - 5, smile: 12, sweep: 56 }
  // Tight eyes: the smile drops a little below them.
  const smileY = eyeY - 2 + (shape === 'tight' ? 5 : 0)
  // The smile wraps round under the eyes (or the lenses), clear of them by a few units.
  const clear = lens ? lens + 4.5 : h / 2 + 4
  const smile = Math.max(20, Math.min(34, g + clear * 0.72))
  let sweep = 62
  for (; sweep > 24; sweep -= 2) {
    const a = ((90 - sweep) * Math.PI) / 180
    const [x, y] = [50 + smile * Math.cos(a), smileY + smile * Math.sin(a)]
    if (Math.hypot(x - (50 + g), y - (eyeY - (lens ? 1 : 0))) >= clear) break
  }
  return { eyeX, eyeY, eye: [w, h], lens, smileY, smile, sweep }
}

/** Which way the face looks, in radians: yaw turns it to the viewer's right, pitch tips it up. */
export type FaceTurn = { yaw: number; pitch: number }

/** Some moods look away: focused down at its work, surprised up, calm off to one side, sad down. */
const MOOD_TURN: Record<FaceMood, FaceTurn> = {
  happy: { yaw: 0, pitch: 0 },
  delighted: { yaw: 0, pitch: 0.1 },
  focused: { yaw: -0.32, pitch: -0.14 },
  surprised: { yaw: 0.1, pitch: 0.2 },
  calm: { yaw: 0.3, pitch: 0.04 },
  sad: { yaw: -0.12, pitch: -0.3 },
}

/** Asleep, every dork has this one face, looking down. */
const SLEEPING: FaceTraits = { palette: 0, glasses: 'none', gap: 'mid', eyes: 'mid', mood: 'calm' }
const SLEEPING_TURN: FaceTurn = { yaw: 0, pitch: -0.38 }
const BARE_SLEEPING_TURN: FaceTurn = { yaw: 0, pitch: -0.08 }

/** What a face shows in a state: asleep, the one sleeping face on grey; on error, its own face on red; else its own face and colours. */
function resolveFace(state: DorkIconState, seed: string | undefined, fixed: Partial<FaceTraits> | undefined, mood: FaceMood | undefined, turn: Partial<FaceTurn> | undefined, bare: boolean) {
  // Bare, it sleeps with a smile, its head level: tipped down and with a small mouth it would be a sliver in the box, next to the other states' faces.
  if (state === 'asleep' && bare) return { traits: SLEEPING, feel: 'happy' as FaceMood, p: ASLEEP, look: { ...BARE_SLEEPING_TURN, ...turn } }
  if (state === 'asleep') return { traits: SLEEPING, feel: SLEEPING.mood, p: ASLEEP, look: { ...SLEEPING_TURN, ...turn } }
  const traits = { ...faceTraits(seed), ...fixed }
  const feel = mood ?? traits.mood
  return { traits, feel, p: state === 'error' ? ERROR : PALETTES[traits.palette]!, look: { ...MOOD_TURN[feel], ...turn } }
}

type Pt = readonly [number, number]
const ORB_R = 46

/**
 * The orb is a sphere: the face is drawn flat (0 to 100, as before), then each point is wrapped onto the ball (its distance from the
 * middle becomes an angle round it), turned, and seen from the front. So the face curves round the ball, and a turned face slides
 * toward the edge and narrows there. `z` is how far the point faces the viewer (below 0, it is round the back).
 */
function sphere({ yaw, pitch }: FaceTurn) {
  const [cy, sy, cp, sp] = [Math.cos(yaw), Math.sin(yaw), Math.cos(pitch), Math.sin(pitch)]
  return (u: number, v: number) => {
    const [lon, lat] = [(u - 50) / ORB_R, (v - 50) / ORB_R]
    const [x0, y0, z0] = [Math.cos(lat) * Math.sin(lon), Math.sin(lat), Math.cos(lat) * Math.cos(lon)]
    const [x1, z1] = [x0 * cy + z0 * sy, -x0 * sy + z0 * cy]
    const [y2, z2] = [y0 * cp - z1 * sp, y0 * sp + z1 * cp]
    return [50 + ORB_R * x1, 50 + ORB_R * y2, z2] as const
  }
}
type Projection = ReturnType<typeof sphere>

const n = (v: number) => Math.round(v * 100) / 100

/** A flat outline as a path on the ball, broken where it goes round the back. */
function onBall(pts: readonly Pt[], project: Projection, close = false) {
  let d = ''
  let pen = false
  for (const [u, v] of pts) {
    const [x, y, z] = project(u, v)
    if (z < 0.04) {
      pen = false
      continue
    }
    d += `${pen ? 'L' : 'M'}${n(x)} ${n(y)}`
    pen = true
  }
  return close && d ? `${d}Z` : d
}

const steps = (count: number) => Array.from({ length: count + 1 }, (_, i) => i / count)
/** Points on a circle round (cx, cy), from `a0` to `a1` degrees clockwise from its right. */
const arcPts = (cx: number, cy: number, r: number, a0: number, a1: number, count = 36): Pt[] =>
  steps(count).map((t) => {
    const a = ((a0 + (a1 - a0) * t) * Math.PI) / 180
    return [cx + r * Math.cos(a), cy + r * Math.sin(a)]
  })
const ellipsePts = (cx: number, cy: number, rx: number, ry: number, count = 40): Pt[] => steps(count).map((t) => [cx + rx * Math.cos(t * 2 * Math.PI), cy + ry * Math.sin(t * 2 * Math.PI)])
const quadPts = ([x0, y0]: Pt, [cx, cy]: Pt, [x1, y1]: Pt, count = 24): Pt[] =>
  steps(count).map((t) => [(1 - t) ** 2 * x0 + 2 * (1 - t) * t * cx + t ** 2 * x1, (1 - t) ** 2 * y0 + 2 * (1 - t) * t * cy + t ** 2 * y1])

/** An arc of the smile's circle (radius `r`), `sweep` degrees either side of its lowest point, drawn right to left. */
const smilePts = (l: Layout, r: number, sweep: number) => arcPts(50, l.smileY, r, 90 - sweep, 90 + sweep)

/** A mood's mouth as flat points: an open line, or a closed shape (`closed`), which an open grin (`grin`) also fills. */
function mouthShape(mood: FaceMood, l: Layout): { pts: Pt[]; closed?: boolean; grin?: boolean } {
  const r = l.smile
  switch (mood) {
    case 'happy':
      return { pts: smilePts(l, r, l.sweep) }
    case 'delighted': {
      // The smile's arc closed by a shallow curve across its ends: an open grin.
      const arc = smilePts(l, r, l.sweep - 6)
      const [start, end] = [arc[0]!, arc[arc.length - 1]!]
      return { pts: [...arc, ...quadPts(end, [50, start[1] + r * 0.06], start)], closed: true, grin: true }
    }
    case 'focused':
      return { pts: smilePts(l, r * 0.8, l.sweep * 0.5) }
    case 'calm':
      return { pts: smilePts(l, r * 0.78, l.sweep * 0.36) }
    case 'surprised':
      return { pts: ellipsePts(50, l.smileY + r * 0.78, 4.8, 6), closed: true }
    case 'sad': {
      const y = l.smileY + r * 0.88
      const w = r * 0.42
      return { pts: quadPts([50 - w, y], [50, y - r * 0.34], [50 + w, y]) }
    }
  }
}

function Mouth({ mood, l, color, inside, stroke, project }: { mood: FaceMood; l: Layout; color: string; inside: string; stroke: number; project: Projection }) {
  const { pts, closed, grin } = mouthShape(mood, l)
  const d = onBall(pts, project, closed)
  if (grin) return <path d={d} fill={inside} stroke={color} strokeWidth={stroke} strokeLinejoin="round" />
  return <path d={d} fill="none" stroke={color} strokeWidth={stroke} strokeLinecap="round" strokeLinejoin="round" />
}

/** A closed eye (asleep): a short arc curving down. */
const closedEyePts = (x: number, l: Layout) => quadPts([x - 6, l.eyeY], [x, l.eyeY + 5], [x + 6, l.eyeY])

/** The face's lens outlines and bridge, as flat point runs (empty without glasses). */
function lensPts(l: Layout): Pt[][] {
  if (l.lens === undefined) return []
  return [...l.eyeX.map((x) => ellipsePts(x, l.eyeY - 1, l.lens!, l.lens!)), quadPts([l.eyeX[0] + l.lens, l.eyeY - 2], [50, l.eyeY - 6], [l.eyeX[1] - l.lens, l.eyeY - 2])]
}

/**
 * What a face covers on the ball, in the 100-unit box: its eyes, lenses and mouth, projected as they are drawn (so a turned face
 * counts where it lands). A bare face is fitted to its box by this (`fitBare`).
 */
function inkBox(l: Layout, feel: FaceMood, eyes: 'open' | 'wide' | 'closed', project: Projection) {
  const pts: (readonly [number, number])[] = []
  const line = (run: readonly Pt[]) => {
    for (const [u, v] of run) {
      const [x, y, z] = project(u, v)
      if (z >= 0.04) pts.push([x, y])
    }
  }
  const [w, h] = eyes === 'wide' ? [l.eye[0] * 1.2, l.eye[1] * 1.15] : l.eye
  for (const x of l.eyeX) {
    if (eyes === 'closed') line(closedEyePts(x, l))
    else {
      const [, , z] = project(x, l.eyeY)
      if (z >= 0.12) {
        const [x0, y0] = project(x - w / 2, l.eyeY - h / 2)
        const [x1, y1] = project(x + w / 2, l.eyeY + h / 2)
        pts.push([x0, y0], [x1, y1])
      }
    }
  }
  for (const run of lensPts(l)) line(run)
  line(mouthShape(feel, l).pts)
  if (!pts.length) return undefined
  const xs = pts.map((p) => p[0])
  const ys = pts.map((p) => p[1])
  return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) }
}

/**
 * Big oval eyes, as HTML boxes so blinking and reading move by transform only. Each is wrapped onto the ball: placed where its middle
 * lands, as wide and tall as its edges land apart, tipped to follow the ball's curve, and gone once it turns round the back.
 */
function Eyes({ l, wide, blink, color, project }: { l: Layout; wide: boolean; blink: number; color: string; project: Projection }) {
  // A blink every 7 to 10 seconds, at a point of its own in the cycle.
  const every = 7000 + (blink % 3000)
  const [w, h] = wide ? [l.eye[0] * 1.2, l.eye[1] * 1.15] : l.eye
  return (
    <span aria-hidden className="absolute inset-0">
      {l.eyeX.map((x) => {
        const [cx, cy, cz] = project(x, l.eyeY)
        if (cz < 0.12) return null
        const [lx, ly] = project(x - w / 2, l.eyeY)
        const [rx, ry] = project(x + w / 2, l.eyeY)
        const [tx, ty] = project(x, l.eyeY - h / 2)
        const [bx, by] = project(x, l.eyeY + h / 2)
        const [ew, eh] = [Math.hypot(rx - lx, ry - ly), Math.hypot(bx - tx, by - ty)]
        const tilt = (Math.atan2(ry - ly, rx - lx) * 180) / Math.PI
        return (
          <span key={x} className="absolute" style={{ left: `${cx - ew / 2}%`, top: `${cy - eh / 2}%`, width: `${ew}%`, height: `${eh}%`, transform: tilt ? `rotate(${n(tilt)}deg)` : undefined }}>
            <span className="dork-face-eye absolute inset-0 rounded-full" style={{ backgroundColor: color, animationDuration: `${every}ms`, animationDelay: `-${blink % every}ms` }} />
          </span>
        )
      })}
    </span>
  )
}

/**
 * The face's line colour, the colour inside an open mouth and the line width. Bare, the face takes the surface's own text colour (the
 * `bareTone` class; `currentColor` reaches the eyes, lines and open mouth alike). A face is about half the orb's width, so bare it is
 * drawn BARE_SCALE larger to read at a row's size, its lines at least about 1.2px (there is no orb colour behind them).
 */
function lineStyle(bare: boolean, state: DorkIconState, p: Palette, inkOf: 'light' | 'dark' | undefined, size: number, scale: number) {
  // Bare, the line is as wide on screen whatever the face was scaled by: about 1.2px at least, more at large sizes.
  if (bare) return { color: 'currentColor', inside: 'currentColor', stroke: Math.max(STROKE * BARE_SCALE, 120 / size) / scale }
  return { color: lineColor(state, p, inkOf), inside: DARK_INK, stroke: STROKE }
}

const bareTone = (state: DorkIconState) => BARE_TONE[state] ?? 'text-muted-foreground'

/** The box the face is drawn in: bare, fitted to its box (`fitBare`); else, with `subsurface`, sunk a little under the orb. */
function faceBox(fit: Fit | undefined, subsurface: boolean | undefined, size: number): React.CSSProperties | undefined {
  if (fit) return { transform: `translate(${n(50 - fit.cx)}%, ${n(50 - fit.cy)}%) scale(${n(fit.scale)})`, transformOrigin: `${n(fit.cx)}% ${n(fit.cy)}%` }
  return subsurface ? { opacity: 0.86, filter: `blur(${size * 0.003}px)` } : undefined
}

type OrbIds = { clip: string; blur: string; grain: string; glow: string; rim: string; edge: string }

/** The orb: a base colour, four blurred colour blobs, a rim of light and film grain, in one SVG. */
function Orb({ ids, p, edge, bloom, grain, size, asleep }: { ids: OrbIds; p: Palette; edge: string; bloom: boolean; grain: number; size: number; asleep: boolean }) {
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
  const { traits, feel, p, look } = resolveFace(state, seed, fixed, mood, turn, bare)
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const eyes = state === 'asleep' ? 'closed' : feel === 'surprised' ? 'wide' : 'open'
  const l = layoutOf(traits)
  // Looking up (the app icon) tips the face up the ball.
  const project = sphere({ yaw: look.yaw, pitch: look.pitch + (lookUp ?? 0) * 0.42 })
  const fit = bare ? fitBare(inkBox(l, feel, eyes, project)) : undefined
  const { color, inside, stroke } = lineStyle(bare, state, p, inkOf, size, fit?.scale ?? 1)
  const moving = isMoving(state, bare)
  // Fine grain on small faces (about a pixel), a little coarser on big ones (about two), so it still shows once an icon is scaled down.
  const grain = (Math.max(0.475, 0.85 * Math.min(1, 112 / size)) * size) / 100
  // The layers are sized inline: rows size their icons (`[&_svg]:size-4`), which would shrink them.
  const ids = { clip: `df-clip-${uid}`, blur: `df-blur-${uid}`, grain: `df-grain-${uid}`, glow: `df-glow-${uid}`, rim: `df-rim-${uid}`, edge: `df-edge-${uid}` }
  const edge = shade(p.base, 0.3)

  // The face, wrapped onto the ball and turned (`sphere`).
  const face = (
    <>
      {/* Each dork blinks on its own beat, so a list of faces never blinks together. */}
      {eyes !== 'closed' && <Eyes l={l} wide={eyes === 'wide'} blink={hash(seed)} color={color} project={project} />}
      <svg aria-hidden viewBox="0 0 100 100" width={size} height={size} style={{ width: size, height: size }} className="absolute inset-0 overflow-visible">
        <g fill="none" stroke={color} strokeWidth={stroke - 0.4} strokeLinecap="round" strokeLinejoin="round">
          {lensPts(l).map((run, i, all) => (
            <path key={i} d={onBall(run, project, i < all.length - 1)} />
          ))}
          {eyes === 'closed' && l.eyeX.map((x) => <path key={x} d={onBall(closedEyePts(x, l), project)} />)}
        </g>
        <Mouth mood={feel} l={l} color={color} inside={inside} stroke={stroke} project={project} />
      </svg>
    </>
  )

  return (
    <span
      role="img"
      aria-label={label ?? DORK_ICON_LABEL[state]}
      data-dork-face={state}
      data-fill={bare ? 'none' : undefined}
      data-moving={moving || undefined}
      className={`dork-face relative inline-block shrink-0 ${bare ? bareTone(state) : ''} ${className ?? ''}`}
      style={{ width: size, height: size }}
    >
      {!bare && <Orb ids={ids} p={p} edge={edge} bloom={bloom} grain={grain} size={size} asleep={asleep} />}
      {/* The face sways and tilts as one while the dork works (styles.css). */}
      <span aria-hidden className="dork-face-look absolute inset-0">
        {subsurface && (
          <span className="absolute inset-0" style={{ opacity: 0.5, filter: `blur(${size * 0.02}px)` }}>
            {face}
          </span>
        )}
        <span className="absolute inset-0" style={faceBox(fit, subsurface, size)}>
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
