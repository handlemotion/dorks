import { useEffect, useRef } from 'react'
import { faceDrawing, parseFaceCode } from '@dorks/shared'
import { DorkFace } from './DorkFace'

/** A ball: its face (a face code), its centre in % of the page, and its size in px. `wide` balls sit beside the composer, so they need a wide page. */
type Ball = { face: string; x: number; y: number; size: number; wide?: boolean }

/**
 * Three depths, far to near. `shift` is how far (px) a depth moves when the cursor goes from the centre to an edge. The far balls are
 * small, soft and faded; the middle ones are in focus; the near ones are big, out of focus and cut by the page's edges.
 */
const DEPTHS: { shift: number; blur: number; opacity: number; balls: Ball[] }[] = [
  {
    shift: 5,
    blur: 3,
    opacity: 0.4,
    balls: [
      { face: 'I-022-H', x: 33, y: 13, size: 24 },
      { face: 'S-012-H', x: 64, y: 10, size: 20 },
      { face: 'L-022-C', x: 7, y: 47, size: 26, wide: true },
      { face: 'M-012-H', x: 91, y: 61, size: 22, wide: true },
      { face: 'V-022-H', x: 58, y: 88, size: 26 },
      { face: 'C-012-C', x: 29, y: 74, size: 18 },
    ],
  },
  {
    shift: 14,
    blur: 0,
    opacity: 0.9,
    balls: [
      { face: 'S-022-D', x: 15, y: 25, size: 54 },
      { face: 'L-122-H', x: 85, y: 38, size: 46, wide: true },
      { face: 'V-012-H', x: 19, y: 65, size: 44, wide: true },
      { face: 'M-022-D', x: 73, y: 77, size: 60 },
    ],
  },
  {
    shift: 30,
    blur: 9,
    opacity: 0.75,
    balls: [
      { face: 'C-022-H', x: 3, y: 96, size: 210 },
      { face: 'I-122-H', x: 100, y: 22, size: 170 },
    ],
  },
]

function GlowingBall({ face, x, y, size, wide }: Ball) {
  const traits = parseFaceCode(face)
  const { base, rim } = faceDrawing({ state: 'awake', seed: face, traits, size }).palette
  return (
    <span className={`absolute ${wide ? 'hidden @min-[1000px]/field:block' : ''}`} style={{ left: `${x}%`, top: `${y}%`, width: size, height: size, margin: -size / 2 }}>
      {/* The deep glow: a gradient, not a blur, so it costs nothing to move. */}
      <span
        className="absolute -inset-full rounded-full opacity-25 dark:opacity-55"
        style={{ background: `radial-gradient(closest-side, ${rim} 0%, color-mix(in oklab, ${base} 55%, transparent) 36%, color-mix(in oklab, ${base} 16%, transparent) 64%, transparent 100%)` }}
      />
      <DorkFace state="awake" seed={face} traits={traits} size={size} label="" />
    </span>
  )
}

/** Moves each depth toward the cursor's side by its own `shift`, easing after it. The loop stops once the depths catch up. */
function useCursorParallax() {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const field = ref.current
    if (!field || !matchMedia('(prefers-reduced-motion: no-preference)').matches) return
    const layers = Array.from(field.children) as HTMLElement[]
    const target = { x: 0, y: 0 }
    const at = { x: 0, y: 0 }
    let frame = 0
    let last = 0
    const step = (now: number) => {
      // Eased by time, so it feels the same at 60 and 120 frames a second.
      const k = 1 - Math.exp(-Math.min(now - last, 50) / 140)
      last = now
      at.x += (target.x - at.x) * k
      at.y += (target.y - at.y) * k
      const settled = Math.abs(target.x - at.x) + Math.abs(target.y - at.y) < 0.002
      if (settled) Object.assign(at, target)
      layers.forEach((layer, i) => {
        const { shift } = DEPTHS[i]!
        layer.style.transform = `translate3d(${(at.x * shift).toFixed(2)}px, ${(at.y * shift).toFixed(2)}px, 0)`
      })
      frame = settled ? 0 : requestAnimationFrame(step)
    }
    const onMove = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return
      target.x = (e.clientX / window.innerWidth) * 2 - 1
      target.y = (e.clientY / window.innerHeight) * 2 - 1
      if (frame) return
      last = performance.now()
      frame = requestAnimationFrame(step)
    }
    window.addEventListener('pointermove', onMove, { passive: true })
    return () => {
      window.removeEventListener('pointermove', onMove)
      cancelAnimationFrame(frame)
    }
  }, [])
  return ref
}

/** The new worker page's backdrop: glowing dork balls at three depths that drift a little with the cursor. Decoration only. */
export function DorkField() {
  const ref = useCursorParallax()
  return (
    <div ref={ref} aria-hidden data-testid="dork-field" className="@container/field pointer-events-none absolute inset-0 -z-10 overflow-clip">
      {DEPTHS.map(({ shift, blur, opacity, balls }) => (
        <div key={shift} className="absolute inset-0 will-change-transform" style={{ opacity, filter: blur ? `blur(${blur}px)` : undefined }}>
          {balls.map((ball) => (
            <GlowingBall key={ball.face} {...ball} />
          ))}
        </div>
      ))}
    </div>
  )
}
