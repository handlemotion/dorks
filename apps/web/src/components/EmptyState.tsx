import type { ReactNode } from 'react'
import {
  Branches,
  Cabinet,
  Dish,
  Drawer,
  Elevator,
  Exploded,
  Format,
  Hub,
  Laptop,
  Lockers,
  Loupe,
  Padlock,
  Patch,
  Plot,
  Plug,
  Query,
  Rail,
  Rebuild,
  Relay,
  Riffle,
  Router,
  Settle,
  Sieve,
  Slow,
  Stack,
  Terminal,
  Vault,
} from '@lucasmarkes/hairline/react'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@dorks/ui/empty'
import { EmptyCamera } from './EmptyCamera'

/** One illustration per surface. Alternate states of the same surface keep its illustration. */
const FIGURES = {
  branches: Branches,
  cabinet: Cabinet,
  camera: EmptyCamera,
  dish: Dish,
  drawer: Drawer,
  elevator: Elevator,
  exploded: Exploded,
  format: Format,
  hub: Hub,
  laptop: Laptop,
  lockers: Lockers,
  loupe: Loupe,
  padlock: Padlock,
  patch: Patch,
  plot: Plot,
  plug: Plug,
  query: Query,
  rail: Rail,
  rebuild: Rebuild,
  relay: Relay,
  riffle: Riffle,
  router: Router,
  settle: Settle,
  sieve: Sieve,
  slow: Slow,
  stack: Stack,
  terminal: Terminal,
  vault: Vault,
}

/** Centers the illustration, message and actions in the available space. On short panels the whole state scrolls. */
export function EmptyState({ figure, title, description, children }: { figure: keyof typeof FIGURES; title: string; description?: string; children?: ReactNode }) {
  const Figure = FIGURES[figure]
  return (
    <Empty className="min-h-0 flex-auto justify-center-safe gap-5 overflow-y-auto px-4 py-6">
      <EmptyHeader className="min-w-0 shrink-0 gap-1">
        <EmptyMedia aria-hidden className="mb-3 w-52 max-w-full [&_svg]:pointer-events-auto">
          <Figure tabIndex={-1} className="w-full" />
        </EmptyMedia>
        <EmptyTitle className="text-sm font-medium tracking-normal wrap-anywhere">{title}</EmptyTitle>
        {description && <EmptyDescription className="text-sm wrap-anywhere">{description}</EmptyDescription>}
      </EmptyHeader>
      {children && <EmptyContent className="shrink-0 flex-row flex-wrap justify-center gap-2">{children}</EmptyContent>}
    </Empty>
  )
}
