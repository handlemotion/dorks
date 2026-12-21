import type { CSSProperties } from 'react'
import { LOADER_DORKS } from '@dorks/ui/dork-loader'
import { DorkFace, faceCode, faceTraits, parseFaceCode, type FaceMood, type FaceTraits } from '#/components/DorkFace'

/** The icon's dork, S-012-H: orange-red (Sunset) with a white face, no glasses, eyes close together, smiling, on deep plum. */
const FACE: Partial<FaceTraits> = parseFaceCode('S-012-H')!
/** The one before it: lilac (Iris) with a dark face. */
const LILAC: Partial<FaceTraits> = parseFaceCode('I-022-H')!

/** Where the ball sits on the tile, as fractions of the tile: its diameter, its centre, and a tilt. */
type Placement = { name: string; d: number; x: number; y: number; tilt?: number; lookUp?: number; bloom?: boolean; subsurface?: boolean }

const PLACEMENTS: Placement[] = [
  { name: 'Ball in the centre', d: 0.64, x: 0.5, y: 0.5 },
  { name: 'Ball fills the tile', d: 1.42, x: 0.5, y: 0.5 },
  { name: 'Peeking from the bottom', d: 0.96, x: 0.5, y: 0.8 },
  { name: 'Peeking from the corner', d: 1.02, x: 0.78, y: 0.8, tilt: -20 },
]

/** The chosen one: the big ball, higher again, its glow inside its edge only. */
export const CHOSEN: Placement = { name: 'Higher, under the surface', d: 1.2, x: 0.5, y: 0.83, lookUp: 0.8, bloom: false, subsurface: true }

/** The last steps up, and the outer glow it had (`/#/dev/app-icon` compares them). */
const HEIGHTS: Placement[] = [
  { name: 'As in #746, outer glow', d: 1.2, x: 0.5, y: 0.9, lookUp: 0.8 },
  { name: 'Same height, inner glow', d: 1.2, x: 0.5, y: 0.9, lookUp: 0.8, bloom: false },
  { ...CHOSEN, name: 'Higher, crisp face', subsurface: false },
  CHOSEN,
]

/** A tile's backdrop, drawn around the ball (`p`), and whether the ball sits on it as on a dark page (a glowing edge). */
type Background = { name: string; dark: boolean; css: (p: Placement, size: number) => string }

/** Rings spreading out from the ball, fading toward the top. */
const ripples = (p: Placement, size: number, ring: string, base: string) => {
  const step = size * 0.075
  return `radial-gradient(circle at 50% ${p.y * 100}%, transparent 0%, ${base} 85%), repeating-radial-gradient(circle at 50% ${p.y * 100}%, ${ring} 0 ${step * 0.12}px, transparent ${step * 0.12}px ${step}px), ${base}`
}

export const BACKGROUNDS: Background[] = [
  { name: 'Deep indigo', dark: true, css: (p) => `radial-gradient(circle at 50% ${p.y * 100}%, #4a2f9a 0%, #2a1a63 38%, #140c33 75%)` },
  { name: 'Teal, its complement', dark: true, css: (p) => `radial-gradient(circle at 50% ${p.y * 100}%, #1f8a8a 0%, #11545e 40%, #0a2f38 80%)` },
  { name: 'Ripples on indigo', dark: true, css: (p, s) => ripples(p, s, 'rgb(190 170 255 / 0.22)', '#170e3a') },
  { name: 'Dusk', dark: true, css: () => 'linear-gradient(180deg, #1d1446 0%, #4b2a86 45%, #d86fa8 100%)' },
  { name: 'Peach, warm complement', dark: false, css: (p) => `radial-gradient(circle at 50% ${p.y * 100}%, #fff3e6 0%, #ffd6b8 55%, #ffb995 100%)` },
  { name: 'Lilac to pink, pastel', dark: false, css: () => 'linear-gradient(160deg, #f3ecff 0%, #e9ddff 45%, #ffdcee 100%)' },
  { name: 'Ripples on lilac', dark: false, css: (p, s) => ripples(p, s, 'rgb(120 90 220 / 0.14)', '#f1eaff') },
  { name: 'Mint', dark: false, css: (p) => `radial-gradient(circle at 50% ${p.y * 100}%, #f2fff8 0%, #c9f5df 60%, #a6ecd0 100%)` },
]

/** The chosen direction: a big ball peeking up from the bottom centre, leaning back to look up. */
const PEEKS: Placement[] = [
  { name: 'Big, looking up', d: 1.2, x: 0.5, y: 0.98, lookUp: 0.8 },
  { name: 'Bigger, looking up', d: 1.38, x: 0.5, y: 1.05, lookUp: 0.95 },
  { name: 'Biggest, looking up', d: 1.6, x: 0.5, y: 1.14, lookUp: 1 },
]

/** Warmer and brighter tries: each colour with white and dark lines, on deep indigo and on a dark backdrop of its own. */
const DEEP_PLUM: Background = { name: 'Deep plum', dark: true, css: (p) => `radial-gradient(circle at 50% ${p.y * 100}%, #6a1f45 0%, #3a1030 38%, #1a0818 75%)` }
const DEEP_FOREST: Background = { name: 'Deep forest', dark: true, css: (p) => `radial-gradient(circle at 50% ${p.y * 100}%, #1f5a3a 0%, #0f3524 40%, #07190f 78%)` }
const COLOURS: { code: string; ink: 'light' | 'dark'; bg: Background }[] = [
  { code: 'S-012-H', ink: 'light', bg: BACKGROUNDS[0]! },
  { code: 'S-012-H', ink: 'dark', bg: BACKGROUNDS[0]! },
  { code: 'S-012-H', ink: 'light', bg: DEEP_PLUM },
  { code: 'S-012-H', ink: 'dark', bg: DEEP_PLUM },
  { code: 'C-012-H', ink: 'light', bg: BACKGROUNDS[0]! },
  { code: 'C-012-H', ink: 'dark', bg: BACKGROUNDS[0]! },
  { code: 'C-012-H', ink: 'light', bg: DEEP_FOREST },
  { code: 'C-012-H', ink: 'dark', bg: DEEP_FOREST },
]

/** macOS icon grid: an 824 tile in a 1024 canvas, corners about 22.5% of the tile. */
function Tile({
  p,
  dark,
  size,
  traits = FACE,
  bg,
  ink,
  pad = size * 0.1,
  square,
}: {
  p: Placement
  dark: boolean
  size: number
  traits?: Partial<FaceTraits>
  bg?: Background
  ink?: 'light' | 'dark'
  pad?: number
  /** iOS: a full-bleed square, no corners or edge line; the system masks it. */
  square?: boolean
}) {
  const d = p.d * size
  const ball: CSSProperties = { position: 'absolute', left: p.x * size - d / 2, top: p.y * size - d / 2, transform: p.tilt ? `rotate(${p.tilt}deg)` : undefined }
  return (
    <div className={dark ? 'dark' : ''} style={{ padding: pad }}>
      <div
        className="relative overflow-hidden"
        style={{
          width: size,
          height: size,
          borderRadius: square ? 0 : size * 0.225,
          background: bg ? bg.css(p, size) : dark ? 'radial-gradient(circle at 50% 60%, #241a3d 0%, #0c0a12 70%)' : 'radial-gradient(circle at 50% 60%, #ffffff 0%, #efeaf7 80%)',
          boxShadow: square ? undefined : dark ? 'inset 0 0 0 1px rgb(255 255 255 / 0.06)' : 'inset 0 0 0 1px rgb(0 0 0 / 0.06)',
        }}
      >
        <div style={ball}>
          <DorkFace state="awake" seed="app-icon" traits={traits} size={d} lookUp={p.lookUp} bloom={p.bloom} subsurface={p.subsurface} ink={ink} />
        </div>
      </div>
    </div>
  )
}

/** All six palette faces for the 6-dork loader ring option: the 5 LOADER_DORKS plus Mint (palette 1). */
const SIX_DORKS: { seed: string; traits: Partial<FaceTraits> }[] = [
  ...LOADER_DORKS,
  { seed: 'loader-6', traits: { palette: 1, glasses: 'none', gap: 'mid', eyes: 'mid', mood: 'happy' satisfies FaceMood } },
]

/** Centered single face on deep plum: big enough to read at 32px with clean breathing room. */
const CENTERED: Placement = { name: 'Centered face', d: 0.74, x: 0.5, y: 0.5, bloom: false, subsurface: true }

/** A ring of loader dorks peeking up from the bottom of the tile, caught mid-spin with a faint smear behind each orb. */
function LoaderRingTile({
  dorks,
  size,
  ringRadius,
  ballRatio,
  centerY,
  startDeg,
  pad = size * 0.1,
  square,
}: {
  dorks: { seed: string; traits: Partial<FaceTraits> }[]
  size: number
  ringRadius: number
  ballRatio: number
  centerY: number
  startDeg: number
  pad?: number
  square?: boolean
}) {
  const n = dorks.length
  const ball = size * ballRatio
  const r = size * ringRadius
  const cx = size * 0.5
  const cy = size * centerY
  const place = (deg: number): CSSProperties => {
    const a = (deg * Math.PI) / 180
    return { position: 'absolute', left: cx + r * Math.sin(a) - ball / 2, top: cy - r * Math.cos(a) - ball / 2 }
  }
  const smear = [
    { back: 16, opacity: 0.16, blur: size * 0.02 },
    { back: 8, opacity: 0.28, blur: size * 0.01 },
  ]
  return (
    <div className="dark" style={{ padding: pad }}>
      <div
        className="relative overflow-hidden"
        style={{
          width: size,
          height: size,
          borderRadius: square ? 0 : size * 0.225,
          background: `radial-gradient(circle at 50% ${centerY * 100}%, #4a183a 0%, #240c24 45%, #120614 85%)`,
          boxShadow: square ? undefined : 'inset 0 0 0 1px rgb(255 255 255 / 0.06)',
        }}
      >
        {dorks.map(({ seed, traits }, i) => {
          const deg = startDeg + (360 / n) * i
          return (
            <span key={seed}>
              {smear.map(({ back, opacity, blur }) => (
                <span key={back} style={{ ...place(deg - back), opacity, filter: `blur(${blur}px)` }}>
                  <DorkFace state="awake" seed={seed} traits={traits} size={ball} bloom={false} label="" />
                </span>
              ))}
              <span style={place(deg)}>
                <DorkFace state="awake" seed={seed} traits={traits} size={ball} bloom={false} label="" />
              </span>
            </span>
          )
        })}
      </div>
    </div>
  )
}

/** Bare circular Sunset dork face for the favicon (fills the canvas edge-to-edge, transparent outside the orb). */
function BareFavicon({ size }: { size: number }) {
  // DorkFace's orb circle has r=46 inside a 100-unit viewBox; scale slightly so the orb fills ~98% of the favicon box.
  const orb = Math.round(size * (98 / 92))
  const offset = (size - orb) / 2
  return (
    <div className="dark relative overflow-hidden" style={{ width: size, height: size }}>
      <div style={{ position: 'absolute', left: offset, top: offset }}>
        <DorkFace state="awake" seed="app-icon" traits={FACE} size={orb} bloom={false} ink="light" label="Dorks" />
      </div>
    </div>
  )
}

/**
 * The app icon alone, for export (`/#/dev/app-icon-export?canvas=1024&tile=824`): the chosen face and placement on deep plum, centred in a
 * transparent canvas. A headless browser screenshots it to apps/desktop/src-tauri/icons/source.png (docs/desktop.md). `square`: the
 * iPhone's full-bleed tile (`canvas=1024&tile=1024&square=1`, apps/mobile/assets/icon.png and icon-dark.png); `gray` adds its tinted
 * variant (icon-tinted.png), the same art in greys that iOS colours with the wallpaper's tint (docs/mobile.md).
 * `favicon`: just the bare Sunset dork face orb on transparent (`canvas=128&favicon=1`, apps/site/public/favicon.png & apps/web/public/favicon.png).
 */
export function AppIconExport({ canvas, tile, square, gray, favicon }: { canvas: number; tile: number; square?: boolean; gray?: boolean; favicon?: boolean }) {
  return (
    <div data-icon-sheet style={{ width: canvas, height: canvas, filter: gray ? 'grayscale(1)' : undefined }}>
      <style>{'html, body { background: transparent !important } [data-icon-sheet] .dork-face-eye { animation: none !important }'}</style>
      {favicon ? <BareFavicon size={canvas} /> : <Tile p={CHOSEN} dark bg={DEEP_PLUM} ink="light" size={tile} pad={(canvas - tile) / 2} square={square} />}
    </div>
  )
}

/** Dev sheet of app icon ideas (`/#/dev/app-icon`): each placement on a dark and a light tile, then at dock and menu sizes. */
export function AppIcons() {
  return (
    <div data-icon-sheet className="min-h-screen bg-neutral-100 p-8 text-neutral-900">
      {/* Icons are still: no blinking. */}
      <style>{'[data-icon-sheet] .dork-face-eye { animation: none !important }'}</style>
      <div className="mb-3 text-xs font-medium text-neutral-600">Favicon (bare red/Sunset dork face) + tab title “Dorks”</div>
      <div className="mb-8 flex flex-wrap items-center gap-6">
        <div className="flex items-center gap-3 rounded-xl bg-white px-4 py-3 shadow-xs ring-1 ring-neutral-200">
          <BareFavicon size={48} />
          <BareFavicon size={32} />
          <BareFavicon size={16} />
        </div>
        <div className="flex items-center gap-2 rounded-full bg-white px-4 py-2 shadow-xs ring-1 ring-neutral-200">
          <BareFavicon size={16} />
          <span className="text-sm font-medium text-neutral-900">Dorks</span>
        </div>
      </div>

      <div className="mb-3 text-xs font-medium text-neutral-600">App icon options (200px, 64px, 32px)</div>
      <div className="mb-12 grid w-max grid-cols-4 gap-x-6 gap-y-2">
        <div className="flex flex-col items-center">
          <Tile p={CHOSEN} dark bg={DEEP_PLUM} ink="light" size={200} />
          <div className="flex items-end">
            <Tile p={CHOSEN} dark bg={DEEP_PLUM} ink="light" size={64} />
            <Tile p={CHOSEN} dark bg={DEEP_PLUM} ink="light" size={32} />
          </div>
          <span className="mt-1 text-xs font-medium text-neutral-700">1. Current (peeking)</span>
        </div>
        <div className="flex flex-col items-center">
          <Tile p={CENTERED} dark bg={DEEP_PLUM} ink="light" size={200} />
          <div className="flex items-end">
            <Tile p={CENTERED} dark bg={DEEP_PLUM} ink="light" size={64} />
            <Tile p={CENTERED} dark bg={DEEP_PLUM} ink="light" size={32} />
          </div>
          <span className="mt-1 text-xs font-medium text-neutral-700">2. Centered face</span>
        </div>
        <div className="flex flex-col items-center">
          <LoaderRingTile dorks={SIX_DORKS} size={200} ringRadius={0.4} ballRatio={0.3} centerY={0.78} startDeg={0} />
          <div className="flex items-end">
            <LoaderRingTile dorks={SIX_DORKS} size={64} ringRadius={0.4} ballRatio={0.3} centerY={0.78} startDeg={0} />
            <LoaderRingTile dorks={SIX_DORKS} size={32} ringRadius={0.4} ballRatio={0.3} centerY={0.78} startDeg={0} />
          </div>
          <span className="mt-1 text-xs font-medium text-neutral-700">3. 6 faces spinning from bottom</span>
        </div>
        <div className="flex flex-col items-center">
          <LoaderRingTile dorks={LOADER_DORKS} size={200} ringRadius={0.29} ballRatio={0.28} centerY={0.52} startDeg={0} />
          <div className="flex items-end">
            <LoaderRingTile dorks={LOADER_DORKS} size={64} ringRadius={0.29} ballRatio={0.28} centerY={0.52} startDeg={0} />
            <LoaderRingTile dorks={LOADER_DORKS} size={32} ringRadius={0.29} ballRatio={0.28} centerY={0.52} startDeg={0} />
          </div>
          <span className="mt-1 text-xs font-medium text-neutral-700">4. Loader ring (centered)</span>
        </div>
      </div>

      <div className="mb-2 text-xs text-neutral-500">Orange-red (Sunset) and lime (Citrus), face under the surface</div>
      <div className="mb-10 grid w-max grid-cols-4 gap-x-4 gap-y-1">
        {COLOURS.map((c) => {
          const traits = parseFaceCode(c.code)!
          return (
            <div key={`${c.code}-${c.ink}-${c.bg.name}`} className="flex flex-col items-center">
              <Tile p={CHOSEN} dark bg={c.bg} size={200} traits={traits} ink={c.ink} />
              <div className="flex items-end">
                <Tile p={CHOSEN} dark bg={c.bg} size={64} traits={traits} ink={c.ink} />
                <Tile p={CHOSEN} dark bg={c.bg} size={32} traits={traits} ink={c.ink} />
              </div>
              <span className="text-xs text-neutral-500">
                {c.code}, {c.ink === 'light' ? 'white' : 'dark'} face, {c.bg.name.toLowerCase()}
              </span>
            </div>
          )
        })}
      </div>
      <div className="mb-2 text-xs text-neutral-500">V-012-H, then tight (V-002-H) and on the sides (V-042-H), on deep indigo, stepping up </div>
      <div className="mb-10 grid w-max grid-cols-4 gap-x-4 gap-y-1">
        {[parseFaceCode('V-012-H')!, parseFaceCode('V-002-H')!, parseFaceCode('V-042-H')!].flatMap((traits, row) =>
          HEIGHTS.map((p) => (
            <div key={`${row}-${p.name}`} className="flex flex-col items-center">
              <Tile p={p} dark bg={BACKGROUNDS[0]} size={200} traits={traits} />
              <div className="flex items-end">
                <Tile p={p} dark bg={BACKGROUNDS[0]} size={64} traits={traits} />
                <Tile p={p} dark bg={BACKGROUNDS[0]} size={32} traits={traits} />
              </div>
              <span className="text-xs text-neutral-500">
                {faceCode({ ...faceTraits(undefined), ...traits })}, {p.name.toLowerCase()}
              </span>
            </div>
          )),
        )}
      </div>
      <div className="mb-2 text-xs text-neutral-500">S-012-H, white face, big and higher, on other backgrounds</div>
      <div className="mb-10 grid w-max grid-cols-4 gap-x-4 gap-y-1">
        {BACKGROUNDS.map((bg) => (
          <div key={bg.name} className="flex flex-col items-center">
            <Tile p={CHOSEN} dark={bg.dark} bg={bg} ink="light" size={200} />
            <div className="flex items-end">
              <Tile p={CHOSEN} dark={bg.dark} bg={bg} ink="light" size={64} />
              <Tile p={CHOSEN} dark={bg.dark} bg={bg} ink="light" size={32} />
            </div>
            <span className="text-xs text-neutral-500">{bg.name}</span>
          </div>
        ))}
      </div>
      <div className="mb-10 grid w-max grid-cols-3 gap-x-6 gap-y-2">
        {PEEKS.map((p) => (
          <div key={p.name} className="text-center text-xs text-neutral-500">
            {p.name}
          </div>
        ))}
        {PEEKS.map((p) => (
          <Tile key={p.name} p={p} dark size={220} />
        ))}
        {PEEKS.map((p) => (
          <Tile key={p.name} p={p} dark={false} size={220} />
        ))}
        {PEEKS.map((p) => (
          <div key={p.name} className="flex items-end justify-center">
            <Tile p={p} dark size={64} />
            <Tile p={p} dark={false} size={64} />
            <Tile p={p} dark size={32} />
            <Tile p={p} dark={false} size={32} />
          </div>
        ))}
      </div>
      <div className="mb-2 text-xs text-neutral-500">Earlier ideas</div>
      <div className="grid w-max grid-cols-4 gap-x-6 gap-y-2">
        {PLACEMENTS.map((p) => (
          <div key={p.name} className="text-center text-xs text-neutral-500">
            {p.name}
          </div>
        ))}
        {PLACEMENTS.map((p) => (
          <Tile key={p.name} p={p} dark size={200} />
        ))}
        {PLACEMENTS.map((p) => (
          <Tile key={p.name} p={p} dark={false} size={200} />
        ))}
        {PLACEMENTS.map((p) => (
          <div key={p.name} className="flex items-end justify-center">
            <Tile p={p} dark size={64} />
            <Tile p={p} dark={false} size={64} />
            <Tile p={p} dark size={32} />
            <Tile p={p} dark={false} size={32} />
          </div>
        ))}
      </div>
      <div className="mt-8 mb-2 text-xs text-neutral-500">Other faces, centred</div>
      <div className="flex">
        {(
          [
            { palette: 0, glasses: 'big', gap: 'mid', eyes: 'mid', mood: 'happy' },
            { palette: 1, glasses: 'none', gap: 'mid', eyes: 'big', mood: 'delighted' },
            { palette: 2, glasses: 'round', gap: 'close', eyes: 'mid', mood: 'happy' },
            { palette: 3, glasses: 'none', gap: 'close', eyes: 'big', mood: 'happy' },
          ] as const
        ).map((t, i) => (
          <Tile key={i} p={PLACEMENTS[0]!} dark size={140} traits={t} />
        ))}
      </div>
    </div>
  )
}
