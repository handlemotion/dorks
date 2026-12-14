import type { ReactNode } from 'react'
import type { FaceMood } from '@dorks/shared'
import { DorkFace } from '@dorks/ui/dork-face'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@dorks/ui/empty'

/**
 * How the empty state's dork feels, on the grey asleep ball: asleep while there is nothing yet (or the thing is asleep), sad when
 * something failed or is gone, curious when a search found nothing, calm when it waits on a step that is the reader's (sign in,
 * connect), focused while it waits on output, happy for a welcome.
 */
export type EmptyFace = 'asleep' | 'sad' | 'curious' | 'calm' | 'focused' | 'happy'
const MOODS: Record<Exclude<EmptyFace, 'asleep'>, FaceMood> = { sad: 'sad', curious: 'surprised', calm: 'calm', focused: 'focused', happy: 'happy' }
/** One plain face for every empty state: no glasses, eyes mid-spaced and mid-sized. */
const PLAIN = { glasses: 'none', gap: 'mid', eyes: 'mid' } as const

/** An empty state's face: the grey ball, feeling `face`. */
export function EmptyFaceMark({ face, size = 56 }: { face: EmptyFace; size?: number }) {
  return <DorkFace asleep state={face === 'asleep' ? 'asleep' : 'awake'} mood={face === 'asleep' ? undefined : MOODS[face]} tone="grey" traits={PLAIN} size={size} />
}

export const EMPTY_FACES: EmptyFace[] = ['asleep', 'sad', 'curious', 'calm', 'focused', 'happy']

/** Centers the face, message and actions in the available space. On short panels the whole state scrolls. */
export function EmptyState({ face, title, description, children }: { face: EmptyFace; title: string; description?: string; children?: ReactNode }) {
  return (
    <Empty className="min-h-0 flex-auto justify-center-safe gap-5 overflow-y-auto px-4 py-6">
      <EmptyHeader className="min-w-0 shrink-0 gap-1">
        <EmptyMedia aria-hidden className="mb-3" data-empty-face={face}>
          <EmptyFaceMark face={face} />
        </EmptyMedia>
        <EmptyTitle className="text-sm font-medium tracking-normal wrap-anywhere">{title}</EmptyTitle>
        {description && <EmptyDescription className="text-sm wrap-anywhere">{description}</EmptyDescription>}
      </EmptyHeader>
      {children && <EmptyContent className="shrink-0 flex-row flex-wrap justify-center gap-2">{children}</EmptyContent>}
    </Empty>
  )
}
