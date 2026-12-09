import type { CSSProperties } from 'react'
import { DorkFace, type FaceTraits } from '#/components/DorkFace'

/** The icon's dork: lilac, no glasses, eyes a little apart, smiling. */
const FACE: Partial<FaceTraits> = { palette: 4, glasses: 'none', gap: 'mid', eyes: 'mid', mood: 'happy' }

/** Where the ball sits on the tile, as fractions of the tile: its diameter, its centre, and a tilt. */
type Placement = { name: string; d: number; x: number; y: number; tilt?: number; lookUp?: number }

const PLACEMENTS: Placement[] = [
  { name: 'Ball in the centre', d: 0.64, x: 0.5, y: 0.5 },
  { name: 'Ball fills the tile', d: 1.42, x: 0.5, y: 0.5 },
  { name: 'Peeking from the bottom', d: 0.96, x: 0.5, y: 0.8 },
  { name: 'Peeking from the corner', d: 1.02, x: 0.78, y: 0.8, tilt: -20 },
]

/** The chosen direction: a big ball peeking up from the bottom centre, leaning back to look up. */
const PEEKS: Placement[] = [
  { name: 'Big, looking up', d: 1.2, x: 0.5, y: 0.98, lookUp: 0.8 },
  { name: 'Bigger, looking up', d: 1.38, x: 0.5, y: 1.05, lookUp: 0.95 },
  { name: 'Biggest, looking up', d: 1.6, x: 0.5, y: 1.14, lookUp: 1 },
]

/** macOS icon grid: an 824 tile in a 1024 canvas, corners about 22.5% of the tile. */
function Tile({ p, dark, size, traits = FACE }: { p: Placement; dark: boolean; size: number; traits?: Partial<FaceTraits> }) {
  const d = p.d * size
  const ball: CSSProperties = { position: 'absolute', left: p.x * size - d / 2, top: p.y * size - d / 2, transform: p.tilt ? `rotate(${p.tilt}deg)` : undefined }
  return (
    <div className={dark ? 'dark' : ''} style={{ padding: size * 0.1 }}>
      <div
        className="relative overflow-hidden"
        style={{
          width: size,
          height: size,
          borderRadius: size * 0.225,
          background: dark ? 'radial-gradient(circle at 50% 60%, #241a3d 0%, #0c0a12 70%)' : 'radial-gradient(circle at 50% 60%, #ffffff 0%, #efeaf7 80%)',
          boxShadow: dark ? 'inset 0 0 0 1px rgb(255 255 255 / 0.06)' : 'inset 0 0 0 1px rgb(0 0 0 / 0.06)',
        }}
      >
        <div style={ball}>
          <DorkFace state="awake" seed="app-icon" traits={traits} size={d} lookUp={p.lookUp} />
        </div>
      </div>
    </div>
  )
}

/** Dev sheet of app icon ideas (`/#/dev/app-icon`): each placement on a dark and a light tile, then at dock and menu sizes. */
export function AppIcons() {
  return (
    <div data-icon-sheet className="min-h-screen bg-neutral-100 p-8 text-neutral-900">
      {/* Icons are still: no blinking. */}
      <style>{'[data-icon-sheet] .dork-face-eye { animation: none !important }'}</style>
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
