import type { PreviewRun } from '@dorks/shared'
import { cn } from 'cn'

// The Preview environment as a place, not a card: an isometric glass volume on a plate that fills one floor per step of the run, from
// the floor up. A finished floor is solid blue; the floor being worked on is only its outline, running; what is still to come is a
// dashed ring. Each finished or running floor carries its name in the same space, beside it, on a thin leader. The camera leans in on
// the floor being worked on, and once the run is compared the whole stack takes the verdict's colour. Pure SVG and CSS transitions;
// a reader who asked for less motion gets it still.

type Pt = [number, number]

const VB_W = 420
const VB_H = 190
const SIDE = 54
const TH = 7
const GAP = 3.2
const S = 1.38
const COS = Math.SQRT1_2
const ELEV = 0.866 // cos(30°): the 2:1 view
const EASE = 'cubic-bezier(.32,.72,0,1)'

function footprint(x0: number, y0: number, x1: number, y1: number, r: number, n = 6): Pt[] {
  const out: Pt[] = []
  const corners: Pt[] = [
    [x1 - r, y0 + r],
    [x1 - r, y1 - r],
    [x0 + r, y1 - r],
    [x0 + r, y0 + r],
  ]
  corners.forEach(([cx, cy], c) => {
    for (let k = 0; k <= n; k++) {
      const a = ((-90 + 90 * c + (90 * k) / n) * Math.PI) / 180
      out.push([cx + r * Math.cos(a), cy + r * Math.sin(a)])
    }
  })
  return out
}

function hull(pts: Pt[]): Pt[] {
  const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const cross = (o: Pt, a: Pt, b: Pt) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
  const half = (list: Pt[]) => {
    const h: Pt[] = []
    for (const q of list) {
      while (h.length >= 2 && cross(h[h.length - 2]!, h[h.length - 1]!, q) <= 0) h.pop()
      h.push(q)
    }
    return h.slice(0, -1)
  }
  return half(p).concat(half([...p].reverse()))
}

const d = (pts: Pt[]) => 'M' + pts.map((q) => q[0].toFixed(1) + ' ' + q[1].toFixed(1)).join('L') + 'Z'

type Tone = 'blue' | 'green' | 'red'

/** The fill of finished floors: blue while the run goes, the verdict's colour once it is compared. Both themes. */
const TONES: Record<Tone, string> = {
  blue: '[--sc-top:var(--color-blue-200)] [--sc-a:var(--color-blue-500)] [--sc-b:var(--color-blue-400)] [--sc-edge:var(--color-blue-600)] [--sc-wash:var(--color-blue-500)] dark:[--sc-top:var(--color-blue-300)] dark:[--sc-a:var(--color-blue-700)] dark:[--sc-b:var(--color-blue-600)] dark:[--sc-edge:var(--color-blue-300)]',
  green:
    '[--sc-top:var(--color-emerald-200)] [--sc-a:var(--color-emerald-500)] [--sc-b:var(--color-emerald-400)] [--sc-edge:var(--color-emerald-600)] [--sc-wash:var(--color-emerald-500)] dark:[--sc-top:var(--color-emerald-300)] dark:[--sc-a:var(--color-emerald-700)] dark:[--sc-b:var(--color-emerald-600)] dark:[--sc-edge:var(--color-emerald-300)]',
  red: '[--sc-top:var(--color-red-200)] [--sc-a:var(--color-red-500)] [--sc-b:var(--color-red-400)] [--sc-edge:var(--color-red-600)] [--sc-wash:var(--color-red-500)] dark:[--sc-top:var(--color-red-300)] dark:[--sc-a:var(--color-red-700)] dark:[--sc-b:var(--color-red-600)] dark:[--sc-edge:var(--color-red-300)]',
}

export function toneOf(run: PreviewRun): Tone {
  if (run.status === 'failed' || run.verdict === 'failure') return 'red'
  if (run.status === 'done' && run.verdict === 'success') return 'green'
  return 'blue'
}

const GUIDE = 'stroke-muted-foreground/35'

/** The run as a scene. Its children float in its top-left corner: what the run compares and how it stands. */
export function PreviewScene({ run, className, children }: { run: PreviewRun; className?: string; children?: React.ReactNode }) {
  const n = run.steps.length
  const tone = toneOf(run)
  const vh = n * (TH + GAP) + 9
  const cx = 128
  const P = (x: number, y: number, z: number): Pt => [cx + (x - y) * COS * S, VB_H - 34 + ((x + y) * COS * 0.5 - z * ELEV) * S - (SIDE * COS * 0.5 + 6) * S]
  const pad = 8
  const vol = footprint(-pad, -pad, SIDE + pad, SIDE + pad, 7)
  const plate = footprint(-pad - 12, -pad - 12, SIDE + pad + 12, SIDE + pad + 12, 12)
  const slab = footprint(0, 0, SIDE, SIDE, 6)
  const ring = (fp: Pt[], z: number) => fp.map(([x, y]) => P(x, y, z))
  const zOf = (i: number) => 2 + i * (TH + GAP)
  // The floor in play: the one running, else the next to come (between two reports nothing runs).
  const running = run.steps.findIndex((s) => s.state === 'running')
  const at = running >= 0 ? running : run.steps.findIndex((s) => s.state === 'pending')
  // The camera: on the floor being worked on, a little closer; once the run ends, back on the whole island.
  const live = run.status === 'running'
  const fz = live && at >= 0 ? zOf(at) + TH / 2 : vh / 2.4
  const [fx, fy] = P(SIDE / 2, SIDE / 2, fz)
  const zoom = live && at >= 0 ? 1.12 : 1
  const tx = (live ? cx + 30 : cx + 20) - fx * zoom
  const ty = VB_H / 2 + 6 - fy * zoom
  const base = ring(vol, 0)
  const pick = (f: (a: Pt, b: Pt) => boolean) => base.reduce((b, q, i) => (f(q, base[b]!) ? i : b), 0)
  const drop = (i: number) => {
    const [x, y] = vol[i]!
    return 'M' + P(x, y, 0).join(' ') + 'L' + P(x, y, vh).join(' ')
  }
  const near = [pick((a, b) => a[0] < b[0]), pick((a, b) => a[0] > b[0]), pick((a, b) => a[1] > b[1])]
  const far = pick((a, b) => a[1] < b[1])
  const tint = { transition: 'fill 700ms ' + EASE + ', stroke 700ms ' + EASE + ', stop-color 700ms ' + EASE }
  const id = 'sc-' + run.id.replace(/[^a-z0-9]/gi, '').slice(0, 12)
  // where a floor's label sits: level with the floor's right corner, out to the right of the volume
  const right = slab.reduce((b, q) => (P(q[0], q[1], 0)[0] > P(b[0], b[1], 0)[0] ? q : b))
  const labelX = P(SIDE + pad, -pad, 0)[0] + 26
  return (
    <div className={cn('relative w-full', TONES[tone], className)}>
      <svg viewBox={'0 0 ' + VB_W + ' ' + VB_H} className="block h-auto w-full overflow-visible" aria-hidden>
        <defs>
          <linearGradient id={id + '-side'} x1="0" x2="1">
            <stop offset="0" style={{ stopColor: 'var(--sc-a)', ...tint }} />
            <stop offset="1" style={{ stopColor: 'var(--sc-b)', ...tint }} />
          </linearGradient>
          <radialGradient id={id + '-wash'}>
            <stop offset="0" style={{ stopColor: 'var(--sc-wash)', stopOpacity: 0.13, ...tint }} />
            <stop offset="1" style={{ stopColor: 'var(--sc-wash)', stopOpacity: 0 }} />
          </radialGradient>
        </defs>
        <ellipse cx={cx} cy={VB_H - 52} rx={124} ry={50} fill={'url(#' + id + '-wash)'} />
        <g className="motion-reduce:!transition-none" style={{ transform: 'translate(' + tx + 'px, ' + ty + 'px) scale(' + zoom + ')', transformOrigin: '0 0', transition: 'transform 900ms ' + EASE }}>
          {/* the plate, and the seat the volume stands in */}
          <path d={d(hull([...ring(plate, -5), ...ring(plate, 0)]))} className="fill-background" style={{ stroke: 'var(--sc-edge)', ...tint }} strokeOpacity={0.35} strokeWidth={0.7} />
          <path d={d(ring(plate, 0))} className="fill-background" style={{ stroke: 'var(--sc-edge)', ...tint }} strokeOpacity={0.25} strokeWidth={0.7} />
          <path d={d(ring(vol, 0))} fill="none" style={{ stroke: 'var(--sc-edge)', ...tint }} strokeOpacity={0.4} strokeWidth={0.7} />
          <path d={drop(far)} fill="none" className={GUIDE} strokeWidth={0.6} strokeDasharray="1.6 1.6" />
          {run.steps.map((step, i) => {
            const z = zOf(i)
            const sil = d(hull([...ring(slab, z), ...ring(slab, z + TH)]))
            const top = d(ring(slab, z + TH))
            if (step.state === 'pending') return <path key={i} d={d(ring(slab, z))} fill="none" className={GUIDE} strokeWidth={0.6} strokeDasharray="1.6 1.6" />
            if (step.state === 'running' || step.state === 'failed') {
              const failed = step.state === 'failed'
              return (
                <g key={i} className={failed ? 'text-red-500 dark:text-red-400' : 'text-blue-500 dark:text-blue-400'}>
                  <path d={sil} className="fill-background" stroke="currentColor" strokeOpacity={0.3} strokeWidth={0.8} />
                  <path
                    d={sil}
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={1.1}
                    strokeDasharray={failed ? undefined : '5 4'}
                    className={failed ? '' : 'motion-safe:animate-[sc-march_900ms_linear_infinite]'}
                  />
                  <path d={top} fill="none" stroke="currentColor" strokeOpacity={0.6} strokeWidth={0.7} />
                </g>
              )
            }
            return (
              <g key={i} className="motion-safe:animate-[sc-drop_700ms_cubic-bezier(.32,.72,0,1)_both]" opacity={step.state === 'skipped' ? 0.45 : 1}>
                <path d={sil} fill={'url(#' + id + '-side)'} style={{ stroke: 'var(--sc-edge)', ...tint }} strokeWidth={0.6} />
                <path d={top} style={{ fill: 'var(--sc-top)', stroke: 'var(--sc-edge)', ...tint }} strokeWidth={0.6} />
              </g>
            )
          })}
          <path d={d(ring(vol, vh))} fill="none" className={GUIDE} strokeWidth={0.6} strokeDasharray="1.6 1.6" />
          <path d={near.map(drop).join('')} fill="none" className={GUIDE} strokeWidth={0.6} strokeDasharray="1.6 1.6" />
          {/* each reached floor's name, in the scene, on a leader from its corner */}
          {run.steps.map((step, i) => {
            if (step.state === 'pending') return null
            const [ax, ay] = P(right[0], right[1], zOf(i) + TH / 2)
            const current = step.state === 'running' || step.state === 'failed' || (!live && i === n - 1)
            return (
              <g key={'l' + i} className="motion-safe:animate-[sc-fade_500ms_ease-out_both]">
                <path
                  d={'M' + (ax + 3) + ' ' + ay + 'L' + (labelX - 6) + ' ' + ay}
                  fill="none"
                  className={current ? 'stroke-foreground/40' : GUIDE}
                  strokeWidth={0.5}
                  strokeDasharray={current ? undefined : '1.4 1.6'}
                />
                <circle cx={ax + 2} cy={ay} r={1.1} className={current ? 'fill-foreground/60' : 'fill-muted-foreground/50'} />
                <text
                  x={labelX}
                  y={ay}
                  dominantBaseline="middle"
                  className={cn('font-sans', current ? 'fill-foreground' : 'fill-muted-foreground')}
                  style={{ fontSize: current ? 8.6 : 7.4, fontWeight: current ? 500 : 400 }}
                >
                  {step.label}
                  {step.detail && (
                    <tspan className={step.state === 'failed' ? 'fill-destructive' : 'fill-muted-foreground'} style={{ fontSize: 7 }} dx={6}>
                      {step.detail}
                    </tspan>
                  )}
                </text>
              </g>
            )
          })}
        </g>
      </svg>
      {children && (
        <div className="pointer-events-none absolute top-1 flex flex-col gap-0.5 [&_a]:pointer-events-auto" style={{ left: ((labelX - 8) / VB_W) * 100 + '%' }}>
          {children}
        </div>
      )}
    </div>
  )
}
