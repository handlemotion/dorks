import { createContext } from 'react'
import type { DorkIconState } from './DorkIcon'
import { DorkFace } from './DorkFace'

/** Whose thread this is: the face its messages carry in the left rail. `seed` is the dork's (or worker's) id, so it is the face the sidebar shows; a worker wears its face alone, without the ball (DorkFace `fill="none"`). */
export type ThreadAvatarOf = { seed: string; worker?: boolean; /** Its status at rest (faceRestState): red once it failed, as its ball shows. */ state?: DorkIconState }

export const ThreadAvatarContext = createContext<ThreadAvatarOf | undefined>(undefined)

/** The rail icon's edge in px. The rail (`--thread-rail`, styles.css) is this plus an 11px gap. */
export const RAIL_ICON = 24

/**
 * The icon in a message thread's left rail: the shared avatar (DorkFace), never a status mark. It floats in the rail beside the last
 * bubble of a run (or the typing dots), 5px above the bubble's bottom edge so its centre sits on the last line of text, and takes no room of its own.
 */
export function ThreadAvatar({ of, state = of?.state ?? 'awake' }: { of?: ThreadAvatarOf; state?: DorkIconState }) {
  return (
    <span aria-hidden data-testid="dork-ball" className="pointer-events-none absolute bottom-[5px] -left-(--thread-rail) flex" style={{ width: RAIL_ICON, height: RAIL_ICON }}>
      <DorkFace state={state} seed={of?.seed} fill={of?.worker ? 'none' : 'ball'} size={RAIL_ICON} />
    </span>
  )
}
