import { DorkFace } from '@dorks/ui/dork-face'
import type { DorkIconState } from './DorkIcon'

// The face itself lives in @dorks/ui (dork-face.tsx), shared with the site; its colours, traits, codes and geometry in @dorks/shared
// (face.ts), shared with the phone's DorkFace.
export { BRAND_FACE, DorkFace, DorksLogo } from '@dorks/ui/dork-face'
export { FACE_MOODS, FACE_PALETTES, faceCode, facePalette, faceTraits, PALETTE_CODES, PALETTE_NAMES, parseFaceCode, sentBubble } from '@dorks/shared'
export type { FaceMood, FaceTraits, FaceTurn } from '@dorks/shared'

/**
 * A worker's mark: its face alone, no orb (`fill="none"`), from its own id like a dork's, in muted text colour. It moves while the
 * worker's turn runs and rests asleep or red as the dork's does; a worker that needs the owner or has unread work shows that in its
 * row's words, as a dork's row does. `size` is the box; the face sits inside it. `linePx` sets its lines' width on screen (a sidebar row's,
 * as thin as the icons beside it).
 */
export function WorkerFace({
  state,
  id,
  size = 24,
  linePx,
  label,
  inherit,
  className,
}: {
  state: DorkIconState
  id: string | undefined
  size?: number
  linePx?: number
  label?: string
  /** In the parent's text colour (a sidebar row's) instead of the muted one. */
  inherit?: boolean
  className?: string
}) {
  return <DorkFace fill="none" state={state} seed={id} size={size} linePx={linePx} label={label} inherit={inherit} className={className} />
}
