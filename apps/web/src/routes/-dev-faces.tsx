import { DorkAvatar } from '#/components/ChatList'
import { DORK_ICON_LABEL, type DorkIconState } from '#/components/DorkIcon'
import { DorkFace, FACE_PALETTES, facePalette, type FaceLook } from '#/components/DorkFace'

const LOOKS: FaceLook[] = ['big-glasses', 'no-glasses', 'glasses']

const STATES: DorkIconState[] = ['awake', 'working', 'unread', 'attention', 'asking', 'asleep', 'error']

/** One seed per face palette, so the sheet shows every colour. */
const SEEDS = Array.from({ length: FACE_PALETTES }, (_, i) => {
  for (let n = 0; ; n++) if (facePalette(`dork-${n}`) === i) return `dork-${n}`
})

/** Dev sheet of every dork face (`/#/dev/faces`): each look large, then each palette in each state at the sidebar's 40px, in light and dark. */
export function Faces() {
  return (
    <div className="flex min-h-screen">
      {(['light', 'dark'] as const).map((theme) => (
        <div key={theme} className={`${theme} flex-1 bg-background p-8 text-foreground`}>
          {LOOKS.map((look, i) => (
            <div key={look} className="mb-6">
              <div className="mb-2 text-xs font-medium text-muted-foreground">{look}</div>
              <div className="flex items-end gap-4">
                {STATES.map((s) => (
                  <div key={s} className="flex w-20 flex-col items-center gap-2">
                    <DorkFace state={s} seed={SEEDS[i]} size={72} look={look} />
                    <span className="text-center text-xs text-muted-foreground">{DORK_ICON_LABEL[s]}</span>
                  </div>
                ))}
              </div>
            </div>
          ))}
          <div className="grid w-max gap-3 rounded-xl bg-(--app-sidebar-fill) p-4" style={{ gridTemplateColumns: `repeat(${STATES.length}, 40px)` }}>
            {SEEDS.flatMap((seed) => STATES.map((s) => <DorkAvatar key={seed + s} state={s} seed={seed} />))}
          </div>
        </div>
      ))}
    </div>
  )
}
