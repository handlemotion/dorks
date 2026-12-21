import type { FaceMood, FaceTraits } from "@dorks/shared"
import { DorkFace } from "./dork-face"

/**
 * The full-screen loader: five dorks in five of the face colours (as New dork deals them, no two alike), each with its own
 * expression, chasing each other round a circle. No text: the faces are the message, and `role="status"` names it for screen readers. (A
 * small "dorks" in the centre was tried and left off: it crowds the circle and adds nothing the faces don't say.)
 *
 * Motion (CSS only, compositor-run): each ball rides its own arm round the centre, one turn per cycle on the in-out movement curve,
 * each a beat behind the one ahead, so they bunch as they set off and spread as they settle. A matching counter-turn keeps every face
 * upright. It fades in after a short wait, so a fast load never flashes it. Reduced motion: the circle holds still and the balls
 * breathe in turn (opacity only).
 */

/** Clockwise from the top: the brand's Sunset first, then Lagoon, Citrus, Violet and Lilac, each feeling something different. */
export const LOADER_DORKS: { seed: string; traits: Partial<FaceTraits> }[] = [
  { seed: "loader-1", traits: { palette: 2, glasses: "none", gap: "close", eyes: "mid", mood: "happy" satisfies FaceMood } },
  { seed: "loader-2", traits: { palette: 3, glasses: "round", gap: "mid", eyes: "mid", mood: "focused" } },
  { seed: "loader-3", traits: { palette: 5, glasses: "none", gap: "mid", eyes: "big", mood: "surprised" } },
  { seed: "loader-4", traits: { palette: 0, glasses: "none", gap: "close", eyes: "big", mood: "delighted" } },
  { seed: "loader-5", traits: { palette: 4, glasses: "big", gap: "mid", eyes: "mid", mood: "calm" } },
]

/** Each ball's width, as a share of the loader's. */
export const LOADER_BALL = 0.26

/** One turn, and how far each ball trails the one ahead of it. */
const TURN_MS = 1800
const TRAIL_MS = 40

const CSS = `
.dork-loader { position: relative; display: block; animation: dork-loader-in 240ms cubic-bezier(0.23, 1, 0.32, 1) 180ms both; }
.dork-loader-arm, .dork-loader-spin { position: absolute; inset: 0; }
.dork-loader-ball { position: absolute; left: 50%; top: 0; translate: -50% 0; }
.dork-loader-upright { display: block; }
@keyframes dork-loader-in { from { opacity: 0 } to { opacity: 1 } }
@keyframes dork-loader-spin { to { rotate: 360deg } }
@keyframes dork-loader-unspin { to { rotate: -360deg } }
@keyframes dork-loader-breathe { 0%, 100% { opacity: 1 } 50% { opacity: 0.45 } }
@media (prefers-reduced-motion: no-preference) {
  .dork-loader-spin { animation: dork-loader-spin ${TURN_MS}ms cubic-bezier(0.65, 0, 0.35, 1) infinite; }
  .dork-loader-upright { animation: dork-loader-unspin ${TURN_MS}ms cubic-bezier(0.65, 0, 0.35, 1) infinite; }
}
@media (prefers-reduced-motion: reduce) {
  .dork-loader { animation: none; }
  .dork-loader-upright { animation: dork-loader-breathe 2400ms ease-in-out infinite; }
}
.dork-loader[data-still],
.dork-loader[data-still] .dork-loader-spin,
.dork-loader[data-still] .dork-loader-upright { animation: none; }
`

export function DorkLoader({ size = 120, label = "Loading", still, className }: { size?: number; label?: string; still?: boolean; className?: string }) {
  const ball = Math.round(size * LOADER_BALL)
  return (
    <span role="status" aria-label={label} data-still={still ? "" : undefined} className={`dork-loader ${className ?? ""}`} style={{ width: size, height: size }}>
      <style href="dork-loader" precedence="default">
        {CSS}
      </style>
      {LOADER_DORKS.map(({ seed, traits }, i) => {
        const angle = (360 / LOADER_DORKS.length) * i
        // Each ball is a beat behind the one behind it, so they close up as they speed and open up as they slow; the gap opens behind the
        // leader (the top ball, a whole beat per ball ahead of the last), so no two ever touch.
        const delay = still ? undefined : { animationDelay: `${-(LOADER_DORKS.length - 1 - i) * TRAIL_MS}ms` }
        return (
          <span key={seed} aria-hidden className="dork-loader-arm" style={{ rotate: `${angle}deg` }}>
            <span className="dork-loader-spin" style={delay}>
              <span className="dork-loader-ball" style={{ width: ball, height: ball }}>
                <span className="dork-loader-upright" style={delay}>
                  <span className="block" style={{ rotate: `${-angle}deg` }}>
                    <DorkFace state="awake" seed={seed} traits={traits} size={ball} label="" />
                  </span>
                </span>
              </span>
            </span>
          </span>
        )
      })}
    </span>
  )
}

/**
 * A whole panel, page or section while it loads (a tab of Chat details, a build, an artifact, a settings section): the circle of dorks at
 * the panel size (96px; the full-screen loader is 120px), centred both ways in the room the content will fill. It fills its container
 * in a flex column (flex-1) and in a plain block of a set height, such as a scrolling tab body (h-full), so it never sits near the top.
 * The five-ball circle is never shrunk below this: a small inline spot (a tool's output, a bar) takes DorkPulse instead.
 */
export function PanelLoader({ label = "Loading", size = 96, className }: { label?: string; size?: number; className?: string }) {
  return (
    <div data-slot="panel-loader" className={`flex h-full min-h-32 w-full flex-1 items-center justify-center p-6 ${className ?? ""}`}>
      <DorkLoader size={size} label={label} />
    </div>
  )
}

const PULSE_CSS = `
.dork-loader-pulse { display: inline-block; flex-shrink: 0; animation: dork-loader-in 240ms cubic-bezier(0.23, 1, 0.32, 1) 180ms both; }
.dork-loader-pulse-ball { display: block; }
@keyframes dork-loader-in { from { opacity: 0 } to { opacity: 1 } }
@keyframes dork-loader-pulse { 0%, 100% { opacity: 1; scale: 1 } 50% { opacity: 0.5; scale: 0.86 } }
@media (prefers-reduced-motion: no-preference) { .dork-loader-pulse-ball { animation: dork-loader-pulse 1200ms ease-in-out infinite; } }
@media (prefers-reduced-motion: reduce) { .dork-loader-pulse-ball { animation: dork-loader-breathe 2400ms ease-in-out infinite; } }
@keyframes dork-loader-breathe { 0%, 100% { opacity: 1 } 50% { opacity: 0.45 } }
`

/**
 * The loader for a small inline spot (a tool's output while it runs, a bar's title while it loads): one dork, the loader's lead ball,
 * pulsing in place. The caller centres it in its area. Never a shrunk five-ball circle: below the panel size the circle reads as a smudge.
 */
export function DorkPulse({ size = 16, label = "Loading", className }: { size?: number; label?: string; className?: string }) {
  const lead = LOADER_DORKS[0]!
  return (
    <span role="status" aria-label={label} className={`dork-loader-pulse ${className ?? ""}`} style={{ width: size, height: size }}>
      <style href="dork-loader-pulse" precedence="default">
        {PULSE_CSS}
      </style>
      <span aria-hidden className="dork-loader-pulse-ball">
        <DorkFace state="awake" seed={lead.seed} traits={lead.traits} size={size} label="" />
      </span>
    </span>
  )
}
