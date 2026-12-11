import { pickFaceSeed } from '#/lib/faceSeed'
import { DorkAvatar } from '#/components/ChatList'
import { DORK_ICON_LABEL, type DorkIconState } from '#/components/DorkIcon'
import { EMPTY_FACES, EmptyFaceMark } from '#/components/EmptyState'
import { DorkFace, WorkerFace, FACE_MOODS, faceCode, faceTraits, PALETTE_CODES, PALETTE_NAMES, type FaceTraits } from '#/components/DorkFace'

/** Every face shape (glasses × eye spacing × eye size), in code order, a row per kind of glasses. Only bare faces go tight or to the sides. */
const SHAPES: Pick<FaceTraits, 'glasses' | 'gap' | 'eyes'>[][] = (['none', 'round', 'big'] as const).map((glasses) =>
  (glasses === 'none' ? (['tight', 'close', 'mid', 'wide', 'sides'] as const) : (['close', 'mid', 'wide'] as const)).flatMap((gap) =>
    (['small', 'mid', 'big'] as const).map((eyes) => ({ glasses, gap, eyes })),
  ),
)

/** The two exaggerated shapes, big: eyes high and tight over a lower smile (happy), and eyes on the sides round a small smile (dopey). */
const EXTREMES: FaceTraits[] = [
  { palette: 0, glasses: 'none', gap: 'tight', eyes: 'mid', mood: 'happy' },
  { palette: 0, glasses: 'none', gap: 'sides', eyes: 'mid', mood: 'happy' },
  { palette: 2, glasses: 'none', gap: 'tight', eyes: 'big', mood: 'delighted' },
  { palette: 5, glasses: 'none', gap: 'sides', eyes: 'big', mood: 'surprised' },
]

/** One face turning round the ball, left to right, then tipping down and up. */
const TURNS = [
  { yaw: -0.9, pitch: 0 },
  { yaw: -0.5, pitch: 0 },
  { yaw: 0, pitch: 0 },
  { yaw: 0.5, pitch: 0 },
  { yaw: 0.9, pitch: 0 },
  { yaw: 0, pitch: -0.5 },
  { yaw: 0, pitch: 0.5 },
]

/** The statuses a face shows: moving, grey and red. Unread and attention are in the row. */
const STATES: DorkIconState[] = ['awake', 'working', 'asleep', 'error']

/** A worker also moves while it asks the owner (its turn still runs). */
const WORKER_STATES: DorkIconState[] = [...STATES, 'asking']

/** Six dorks made one after another, each given a colour by New dork's picker: all different. */
const FIRST_SIX = (() => {
  const made: { id: string; faceSeed: string }[] = []
  for (let i = 0; i < 6; i++) made.push({ id: `first-${i}`, faceSeed: pickFaceSeed(made) })
  return made.map((d) => d.faceSeed)
})()

const AGENTS = Array.from({ length: 24 }, (_, i) => `agent-${i}`)

/**
 * Dev sheet of dork faces (`/#/dev/faces`), in light and dark: two dozen dorks, each with the face its id gives it; one dork in each
 * mood it can choose; and the sidebar's 40px avatars in each status.
 */
export function Faces() {
  return (
    <div className="flex min-h-screen">
      {(['light', 'dark'] as const).map((theme) => (
        <div key={theme} className={`${theme} flex-1 bg-background p-8 text-foreground`}>
          <div className="mb-2 text-xs font-medium text-muted-foreground">Empty states: the grey ball, one feeling each</div>
          <div className="mb-8 flex gap-6" data-testid="empty-faces">
            {EMPTY_FACES.map((face) => (
              <div key={face} className="flex flex-col items-center gap-2 text-xs text-muted-foreground">
                <EmptyFaceMark face={face} />
                {face}
              </div>
            ))}
          </div>
          <div className="mb-2 text-xs font-medium text-muted-foreground">The first six dorks, each a different colour</div>
          <div className="mb-8 flex gap-4">
            {FIRST_SIX.map((seed) => (
              <DorkAvatar key={seed} state="awake" seed={seed} />
            ))}
          </div>
          <div className="mb-2 text-xs font-medium text-muted-foreground">Each dork its own face</div>
          <div className="mb-8 grid w-max grid-cols-8 gap-4">
            {AGENTS.map((seed) => {
              const t = faceTraits(seed)
              return (
                <div key={seed} className="flex flex-col items-center gap-1" title={`${t.glasses} glasses, ${t.gap} eyes, ${t.eyes} eyes, ${t.mood}`}>
                  <DorkFace state="awake" seed={seed} size={64} />
                  <span className="font-mono text-[11px] text-muted-foreground">{faceCode(t)}</span>
                </div>
              )
            })}
          </div>
          <div className="mb-2 text-xs font-medium text-muted-foreground">Every shape (code: colour, glasses · spacing · eyes, mood)</div>
          <div className="mb-8 flex flex-col gap-3">
            {SHAPES.map((row) => (
              <div key={row[0]!.glasses} className="flex gap-3">
                {row.map((s) => {
                  const t: FaceTraits = { palette: 4, mood: 'happy', ...s }
                  return (
                    <div key={faceCode(t)} className="flex flex-col items-center gap-1">
                      <DorkFace state="awake" traits={t} size={44} />
                      <span className="font-mono text-[10px] text-muted-foreground">{faceCode(t).slice(2, 5)}</span>
                    </div>
                  )
                })}
              </div>
            ))}
          </div>
          <div className="mb-2 text-xs font-medium text-muted-foreground">Tight and on the sides</div>
          <div className="mb-8 flex gap-4">
            {EXTREMES.map((t) => (
              <div key={faceCode(t)} className="flex flex-col items-center gap-1">
                <DorkFace state="awake" traits={t} size={88} />
                <span className="font-mono text-[11px] text-muted-foreground">{faceCode(t)}</span>
              </div>
            ))}
          </div>
          <div className="mb-2 text-xs font-medium text-muted-foreground">Round the ball: turning, then tipping down and up</div>
          <div className="mb-8 flex gap-3">
            {TURNS.map((turn) => (
              <DorkFace key={`${turn.yaw}:${turn.pitch}`} state="awake" traits={EXTREMES[0]} turn={turn} size={64} />
            ))}
          </div>
          <div className="mb-8 flex gap-3 text-[11px] text-muted-foreground">
            {PALETTE_CODES.map((c, i) => (
              <span key={c} className="flex items-center gap-1.5">
                <DorkFace state="awake" traits={{ palette: i, glasses: 'none', gap: 'mid', eyes: 'mid', mood: 'happy' }} size={20} />
                <span className="font-mono">{c}</span> {PALETTE_NAMES[i]}
              </span>
            ))}
          </div>
          <div className="mb-2 text-xs font-medium text-muted-foreground">Moods a dork can choose</div>
          <div className="mb-8 flex gap-4">
            {FACE_MOODS.map((mood) => (
              <div key={mood} className="flex w-16 flex-col items-center gap-1">
                <DorkFace state="awake" seed={AGENTS[3]} mood={mood} size={56} />
                <span className="text-xs text-muted-foreground">
                  {mood} <span className="font-mono">{faceCode({ ...faceTraits(AGENTS[3]), mood })}</span>
                </span>
              </div>
            ))}
          </div>
          <div className="mb-2 text-xs font-medium text-muted-foreground">Workers: the same faces without the ball, in each status</div>
          <div className="mb-8 grid w-max gap-x-8 gap-y-2 rounded-xl bg-(--app-sidebar-fill) p-4" style={{ gridTemplateColumns: `repeat(${WORKER_STATES.length}, 24px)` }}>
            {AGENTS.slice(0, 5).flatMap((seed) => WORKER_STATES.map((s) => <WorkerFace key={seed + s} state={s} id={seed} />))}
          </div>
          <div className="mb-2 text-xs font-medium text-muted-foreground">Status</div>
          <div className="grid w-max gap-x-8 gap-y-3 rounded-xl bg-(--app-sidebar-fill) p-4" style={{ gridTemplateColumns: `repeat(${STATES.length}, 40px)` }}>
            {STATES.map((s) => (
              <span key={s} className="w-10 text-center text-[10px] whitespace-nowrap text-muted-foreground">
                {DORK_ICON_LABEL[s]}
              </span>
            ))}
            {AGENTS.slice(0, 5).flatMap((seed) => STATES.map((s) => <DorkAvatar key={seed + s} state={s} seed={seed} />))}
          </div>
        </div>
      ))}
    </div>
  )
}
