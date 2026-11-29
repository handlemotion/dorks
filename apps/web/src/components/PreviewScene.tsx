import type { PreviewRun } from '@dorks/shared'
import { cn } from 'cn'

// The Preview environment as a place, not a card: an isometric glass volume on a plate that fills one floor per step of the run, from
// the floor up. A finished floor is solid blue; the floor being worked on is only its outline, running; what is still to come is a
// dashed ring. Each finished or running floor carries its name in the same space, beside it, on a thin leader. The camera leans in on
// the floor being worked on, and once the run is compared the whole stack takes the verdict's colour. Pure SVG and CSS transitions;
// a reader who asked for less motion gets it still.

type Pt = [number, number]

const VB_W = 360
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

/** The run as a scene: the island, and one column of words beside it (the header, then each reached floor). The last floor links to link once the run is done. */
export function PreviewScene({ run, link, className }: { run: PreviewRun; link?: string | null; className?: string }) {
  const n = run.steps.length
  const tone = toneOf(run)
  const vh = n * (TH + GAP) + 9
  const cx = 92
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
  // A fixed camera on the whole island: the run reads by what fills, not by a moving view.
  const live = run.status === 'running'
  const [fx, fy] = P(SIDE / 2, SIDE / 2, vh / 2.2)
  const zoom = 1
  const tx = cx + 4 - fx
  const ty = VB_H / 2 - 8 - fy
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
  // The words: only the floor in play (the one running, else the next; once done, the comparison), beside the stack. The other floors
  // say what they are on hover.
  const col = tx + P(SIDE + pad, -pad, 0)[0] + 22
  const shown = live ? (at >= 0 ? at : n - 1) : run.steps.findIndex((s) => s.state === 'failed') >= 0 && run.status === 'failed' ? run.steps.findIndex((s) => s.state === 'failed') : n - 1
  const rows = [shown].flatMap((i) => {
    const [x, y] = P(right[0], right[1], zOf(i) + TH / 2)
    return [{ i, current: true, ax: tx + x, ay: ty + y }]
  })
  const hint = (step: PreviewRun['steps'][number]) => step.label + (step.detail ? ' · ' + step.detail : '') + (step.state === 'skipped' ? ' · skipped' : '')
  return (
    <div className={cn('relative w-full overflow-hidden', TONES[tone], className)}>
      <svg viewBox={'0 0 ' + VB_W + ' ' + VB_H} className="block h-auto w-full">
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
          <path d={d(hull([...ring(plate, -5), ...ring(plate, 0)]))} className="fill-surface" style={{ stroke: 'var(--sc-edge)', ...tint }} strokeOpacity={0.35} strokeWidth={0.7} />
          <path d={d(ring(plate, 0))} className="fill-surface" style={{ stroke: 'var(--sc-edge)', ...tint }} strokeOpacity={0.25} strokeWidth={0.7} />
          <path d={d(ring(vol, 0))} fill="none" style={{ stroke: 'var(--sc-edge)', ...tint }} strokeOpacity={0.4} strokeWidth={0.7} />
          <path d={drop(far)} fill="none" className={GUIDE} strokeWidth={0.6} strokeDasharray="1.6 1.6" />
          {run.steps.map((step, i) => {
            const z = zOf(i)
            const sil = d(hull([...ring(slab, z), ...ring(slab, z + TH)]))
            const top = d(ring(slab, z + TH))
            if (step.state === 'pending')
              return (
                <path key={i} d={d(ring(slab, z))} fill="none" className={GUIDE} strokeWidth={0.6} strokeDasharray="1.6 1.6">
                  <title>{hint(step)}</title>
                </path>
              )
            if (step.state === 'running' || step.state === 'failed') {
              const failed = step.state === 'failed'
              return (
                <g key={i} className={failed ? 'text-red-500 dark:text-red-400' : 'text-blue-500 dark:text-blue-400'}>
                  <title>{hint(step)}</title>
                  <path d={sil} className="fill-surface" stroke="currentColor" strokeOpacity={0.3} strokeWidth={0.8} />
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
                <title>{hint(step)}</title>
                <path d={sil} fill={'url(#' + id + '-side)'} style={{ stroke: 'var(--sc-edge)', ...tint }} strokeWidth={0.6} />
                <path d={top} style={{ fill: 'var(--sc-top)', stroke: 'var(--sc-edge)', ...tint }} strokeWidth={0.6} />
              </g>
            )
          })}
          <path d={d(ring(vol, vh))} fill="none" className={GUIDE} strokeWidth={0.6} strokeDasharray="1.6 1.6" />
          <path d={near.map(drop).join('')} fill="none" className={GUIDE} strokeWidth={0.6} strokeDasharray="1.6 1.6" />
        </g>
        {/* the leader, from the floor in play to its words */}
        {rows.map((r) => (
          <path
            key={'leader' + r.i}
            d={'M' + (r.ax + 2) + ' ' + r.ay + 'L' + (col - 4) + ' ' + r.ay}
            fill="none"
            className={r.current ? 'stroke-foreground/35' : GUIDE}
            strokeWidth={0.5}
            strokeDasharray={r.current ? undefined : '1.4 1.6'}
            style={{ transition: 'd 700ms ' + EASE }}
          />
        ))}
      </svg>
      {/* the words: one column, one size, one weight; the floor in play in the foreground colour */}
      <div className="pointer-events-none absolute top-0 right-3 bottom-0 [&_a]:pointer-events-auto" style={{ left: (col / VB_W) * 100 + '%' }}>
        {rows.map((r) => {
          const step = run.steps[r.i]!
          const text = (
            <>
              <span className={r.current ? 'text-foreground' : 'text-muted-foreground'}>{step.label}</span>
              {step.detail && <span className={step.state === 'failed' ? 'text-destructive' : 'text-muted-foreground'}>{step.detail}</span>}
            </>
          )
          const cls = 'absolute left-0 flex max-w-full -translate-y-1/2 gap-2 truncate text-sm leading-5 motion-safe:animate-[sc-fade_500ms_ease-out_both]'
          const style = { top: (r.ay / VB_H) * 100 + '%', transition: 'top 700ms ' + EASE }
          return link && r.i === n - 1 && run.status === 'done' ? (
            <a key={r.i} href={link} target="_blank" rel="noreferrer" className={cls + ' hover:[&>span]:text-foreground'} style={style}>
              {text}
            </a>
          ) : (
            <p key={r.i} className={cls} style={style}>
              {text}
            </p>
          )
        })}
      </div>
    </div>
  )
}
