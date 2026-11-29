import type { PreviewRun } from '@dorks/shared'
import { cn } from 'cn'

// The Preview environment as a small isometric island (the Hairline look, in colour): a glass volume on a plate that fills one slab
// per step of the run, floor up. The camera leans in on the slab being worked on; while the run goes the stack is blue, and once it
// is compared the whole stack turns green or red. Pure SVG and CSS transitions; a reader who asked for less motion gets it still.

type Pt = [number, number]

const VB_W = 200
const VB_H = 176
const SIDE = 56
const TH = 6.5
const GAP = 2.6
const S = 1.12
const COS = Math.SQRT1_2
const ELEV = 0.866 // cos(30°): the 2:1 view

/** Screen point of a world point: +x runs down to the right, +y down to the left, z up. */
function project(cx: number, cy: number) {
  return (x: number, y: number, z: number): Pt => [cx + (x - y) * COS * S, cy + ((x + y) * COS * 0.5 - z * ELEV) * S]
}

/** A rounded square footprint, sampled round each corner. */
function footprint(x0: number, y0: number, x1: number, y1: number, r: number, n = 6): [number, number][] {
  const out: [number, number][] = []
  const corners: [number, number, number][] = [
    [x1 - r, y0 + r, -90],
    [x1 - r, y1 - r, 0],
    [x0 + r, y1 - r, 90],
    [x0 + r, y0 + r, 180],
  ]
  for (const [cx, cy, a0] of corners)
    for (let k = 0; k <= n; k++) {
      const a = ((a0 + (90 * k) / n) * Math.PI) / 180
      out.push([cx + r * Math.cos(a), cy + r * Math.sin(a)])
    }
  return out
}

function hull(pts: Pt[]): Pt[] {
  const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const cross = (o: Pt, a: Pt, b: Pt) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
  const lower: Pt[] = []
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, q) <= 0) lower.pop()
    lower.push(q)
  }
  const upper: Pt[] = []
  for (const q of p.reverse()) {
    while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, q) <= 0) upper.pop()
    upper.push(q)
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1))
}

const path = (pts: Pt[]) => 'M' + pts.map((q) => q[0].toFixed(1) + ' ' + q[1].toFixed(1)).join('L') + 'Z'

type Tone = 'blue' | 'green' | 'red'

/** Colour roles per tone, for both themes: the slab's top, its two sides, its edge, and the plate. */
const TONES: Record<Tone, string> = {
  blue: '[--isl-top:var(--color-blue-200)] [--isl-a:var(--color-blue-500)] [--isl-b:var(--color-blue-400)] [--isl-edge:var(--color-blue-600)] [--isl-plate:var(--color-blue-100)] [--isl-glow:var(--color-blue-500)] dark:[--isl-top:var(--color-blue-300)] dark:[--isl-a:var(--color-blue-700)] dark:[--isl-b:var(--color-blue-600)] dark:[--isl-edge:var(--color-blue-300)] dark:[--isl-plate:var(--color-blue-950)]',
  green:
    '[--isl-top:var(--color-emerald-200)] [--isl-a:var(--color-emerald-500)] [--isl-b:var(--color-emerald-400)] [--isl-edge:var(--color-emerald-600)] [--isl-plate:var(--color-emerald-100)] [--isl-glow:var(--color-emerald-500)] dark:[--isl-top:var(--color-emerald-300)] dark:[--isl-a:var(--color-emerald-700)] dark:[--isl-b:var(--color-emerald-600)] dark:[--isl-edge:var(--color-emerald-300)] dark:[--isl-plate:var(--color-emerald-950)]',
  red: '[--isl-top:var(--color-red-200)] [--isl-a:var(--color-red-500)] [--isl-b:var(--color-red-400)] [--isl-edge:var(--color-red-600)] [--isl-plate:var(--color-red-100)] [--isl-glow:var(--color-red-500)] dark:[--isl-top:var(--color-red-300)] dark:[--isl-a:var(--color-red-700)] dark:[--isl-b:var(--color-red-600)] dark:[--isl-edge:var(--color-red-300)] dark:[--isl-plate:var(--color-red-950)]',
}

export function toneOf(run: PreviewRun): Tone {
  if (run.status === 'failed' || run.verdict === 'failure') return 'red'
  if (run.status === 'done' && run.verdict === 'success') return 'green'
  return 'blue'
}

const EASE = 'cubic-bezier(.32,.72,0,1)'

export function PreviewIsland({ run, className }: { run: PreviewRun; className?: string }) {
  const n = run.steps.length
  const tone = toneOf(run)
  const vh = n * (TH + GAP) + 10
  const P = project(VB_W / 2, VB_H - 40)
  const pad = 8
  const vol = footprint(-pad, -pad, SIDE + pad, SIDE + pad, 7)
  const plate = footprint(-pad - 12, -pad - 12, SIDE + pad + 12, SIDE + pad + 12, 12)
  const slab = footprint(0, 0, SIDE, SIDE, 6)
  const ring = (fp: [number, number][], z: number) => fp.map(([x, y]) => P(x, y, z))
  const zOf = (i: number) => 2 + i * (TH + GAP)
  const filled = (i: number) => run.steps[i]!.state !== 'pending'
  // Where the camera leans: the step being worked on; once the run ends, the whole island.
  const focus =
    run.status === 'running'
      ? Math.max(
          0,
          run.steps.findIndex((s) => s.state === 'running'),
        )
      : -1
  const fz = focus >= 0 ? zOf(focus) + TH / 2 : vh / 2
  const [fx, fy] = P(SIDE / 2, SIDE / 2, fz)
  const zoom = focus >= 0 ? 1.2 : 1
  const tx = VB_W / 2 - fx * zoom
  const ty = VB_H / 2 - fy * zoom
  // the volume's near drops: left, right and nearest corner of its footprint on screen
  const base = ring(vol, 0)
  const li = base.reduce((b, q, i) => (q[0] < base[b]![0] ? i : b), 0)
  const ri = base.reduce((b, q, i) => (q[0] > base[b]![0] ? i : b), 0)
  const ni = base.reduce((b, q, i) => (q[1] > base[b]![1] ? i : b), 0)
  const fi = base.reduce((b, q, i) => (q[1] < base[b]![1] ? i : b), 0)
  const drop = (i: number) => {
    const [x, y] = vol[i]!
    const a = P(x, y, 0)
    const b = P(x, y, vh)
    return 'M' + a.join(' ') + 'L' + b.join(' ')
  }
  const fill = { transition: 'fill 700ms ' + EASE + ', stroke 700ms ' + EASE, transitionDelay: '120ms' }
  const id = 'isl-' + run.id.replace(/[^a-z0-9]/gi, '').slice(0, 12)
  return (
    <div aria-hidden className={cn('relative overflow-hidden rounded-[6px]', TONES[tone], className)}>
      {/* the island's ground: a soft wash of the tone from the sides and the floor */}
      <svg viewBox={'0 0 ' + VB_W + ' ' + VB_H} className="block size-full">
        <defs>
          <linearGradient id={id + '-side'} x1="0" x2="1" y1="0" y2="0">
            <stop offset="0" style={{ stopColor: 'var(--isl-a)', ...fill }} />
            <stop offset="1" style={{ stopColor: 'var(--isl-b)', ...fill }} />
          </linearGradient>
          <radialGradient id={id + '-wash'} cx="0.5" cy="0.85" r="0.75">
            <stop offset="0" style={{ stopColor: 'var(--isl-glow)', stopOpacity: 0.16, ...fill }} />
            <stop offset="1" style={{ stopColor: 'var(--isl-glow)', stopOpacity: 0, ...fill }} />
          </radialGradient>
          <linearGradient id={id + '-edges'} x1="0" x2="1" y1="0" y2="0">
            <stop offset="0" style={{ stopColor: 'var(--isl-glow)', stopOpacity: 0.12, ...fill }} />
            <stop offset="0.22" style={{ stopColor: 'var(--isl-glow)', stopOpacity: 0 }} />
            <stop offset="0.78" style={{ stopColor: 'var(--isl-glow)', stopOpacity: 0 }} />
            <stop offset="1" style={{ stopColor: 'var(--isl-glow)', stopOpacity: 0.12, ...fill }} />
          </linearGradient>
        </defs>
        <rect width={VB_W} height={VB_H} fill={'url(#' + id + '-wash)'} />
        <rect width={VB_W} height={VB_H} fill={'url(#' + id + '-edges)'} />
        <g className="motion-reduce:!transition-none" style={{ transform: 'translate(' + tx + 'px, ' + ty + 'px) scale(' + zoom + ')', transformOrigin: '0 0', transition: 'transform 900ms ' + EASE }}>
          {/* the plate */}
          <path d={path(hull([...ring(plate, -5), ...ring(plate, 0)]))} style={{ fill: 'var(--isl-plate)', stroke: 'var(--isl-edge)', ...fill }} strokeWidth={0.7} strokeOpacity={0.5} />
          <path d={path(ring(plate, 0))} style={{ fill: 'var(--isl-plate)', stroke: 'var(--isl-edge)', ...fill }} strokeWidth={0.7} strokeOpacity={0.35} />
          <path d={path(ring(vol, 0))} fill="none" style={{ stroke: 'var(--isl-edge)', ...fill }} strokeWidth={0.6} strokeOpacity={0.45} />
          {/* the volume's far drop, behind the slabs */}
          <path d={drop(fi)} fill="none" className="stroke-muted-foreground/40" strokeWidth={0.6} strokeDasharray="1.6 1.6" />
          {run.steps.map((step, i) => {
            const z = zOf(i)
            if (!filled(i)) return <path key={i} d={path(ring(slab, z))} fill="none" className="stroke-muted-foreground/45" strokeWidth={0.6} strokeDasharray="1.6 1.6" />
            const live = step.state === 'running'
            const failed = step.state === 'failed'
            return (
              <g
                key={i}
                className={cn('origin-center motion-safe:animate-[isl-drop_700ms_cubic-bezier(.32,.72,0,1)_both]', live && 'motion-safe:animate-[isl-breathe_1.6s_ease-in-out_infinite]')}
                style={
                  failed
                    ? {
                        ['--isl-top' as string]: 'var(--color-red-300)',
                        ['--isl-a' as string]: 'var(--color-red-500)',
                        ['--isl-b' as string]: 'var(--color-red-400)',
                        ['--isl-edge' as string]: 'var(--color-red-600)',
                      }
                    : undefined
                }
              >
                <path
                  d={path(hull([...ring(slab, z), ...ring(slab, z + TH)]))}
                  fill={'url(#' + id + '-side)'}
                  style={{ stroke: 'var(--isl-edge)', ...fill }}
                  strokeWidth={0.6}
                  opacity={step.state === 'skipped' ? 0.55 : 1}
                />
                <path d={path(ring(slab, z + TH))} style={{ fill: 'var(--isl-top)', stroke: 'var(--isl-edge)', ...fill }} strokeWidth={live ? 1 : 0.6} opacity={step.state === 'skipped' ? 0.55 : 1} />
              </g>
            )
          })}
          {/* the volume's lid and near drops, in front: glass */}
          <path d={path(ring(vol, vh))} fill="none" className="stroke-muted-foreground/40" strokeWidth={0.6} strokeDasharray="1.6 1.6" />
          <path d={drop(li) + drop(ri) + drop(ni)} fill="none" className="stroke-muted-foreground/40" strokeWidth={0.6} strokeDasharray="1.6 1.6" />
        </g>
      </svg>
    </div>
  )
}
