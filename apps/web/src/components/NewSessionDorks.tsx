import { DorkFace } from '@dorks/ui/dork-face'
import { LOADER_BALL, LOADER_DORKS } from '@dorks/ui/dork-loader'
import { faceRestState } from './DorkIcon'
import { faceSeedOf } from '../lib/faceSeed'

/** The drift's keyframes; the ring turns once every two minutes (the classes below), slow enough to read as stillness that breathes. */
const CSS = `
@keyframes new-session-dorks-drift { to { rotate: 360deg } }
@keyframes new-session-dorks-undrift { to { rotate: -360deg } }
`
const DRIFT = 'motion-safe:animate-[new-session-dorks-drift_120s_linear_infinite]'
const UNDRIFT = 'motion-safe:animate-[new-session-dorks-undrift_120s_linear_infinite]'

type ParentDork = { title: string; state?: Parameters<typeof faceRestState>[0] } & Parameters<typeof faceSeedOf>[0]

/**
 * New session's mark above the composer, in place of a title bar: the loader's five dorks (LOADER_DORKS, as on dorks.build's card) on
 * their ring, at rest. The ring drifts with each face kept upright; reduced motion holds it still. Under a dork, that dork's own face sits
 * in the centre and a small line names it, so the page says whose workspace the session starts in.
 */
export function NewSessionDorks({ dork, size = 132 }: { dork?: ParentDork; size?: number }) {
  const ball = Math.round(size * LOADER_BALL)
  return (
    <div className="flex flex-col items-center gap-3">
      <div aria-hidden data-testid="new-session-dorks" className="relative shrink-0" style={{ width: size, height: size }}>
        <style href="new-session-dorks" precedence="default">
          {CSS}
        </style>
        <span className={`absolute inset-0 ${DRIFT}`}>
          {LOADER_DORKS.map(({ seed, traits }, i) => {
            const angle = (360 / LOADER_DORKS.length) * i
            return (
              <span key={seed} className="absolute inset-0" style={{ rotate: `${angle}deg` }}>
                <span className="absolute top-0 left-1/2 -translate-x-1/2" style={{ width: ball, height: ball }}>
                  <span className={`block ${UNDRIFT}`}>
                    <span className="block" style={{ rotate: `${-angle}deg` }}>
                      <DorkFace state="awake" seed={seed} traits={traits} size={ball} label="" />
                    </span>
                  </span>
                </span>
              </span>
            )
          })}
        </span>
        {dork && (
          <span className="absolute top-1/2 left-1/2 -translate-1/2">
            <DorkFace state={faceRestState(dork.state)} seed={faceSeedOf(dork)} size={Math.round(ball * 1.3)} label="" />
          </span>
        )}
      </div>
      {dork && (
        <p className="text-sm text-muted-foreground" data-testid="new-session-dork">
          New session in <span className="text-foreground">{dork.title}</span>
        </p>
      )}
    </div>
  )
}
