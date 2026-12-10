import { useDorks } from '@dorks/client/react'
import { useSidebar } from '@dorks/ui/sidebar'
import { DorkFace } from './DorkFace'
import { dorkIconState } from './DorkIcon'
import type { DorkView } from './SessionChat'
import { TITLEBAR_CONTROLS_END } from './WindowControls'
import { faceSeedOf } from '../lib/faceSeed'

type Worker = NonNullable<ReturnType<typeof useDorks>>[number]

/** The status line's words: what needs the owner, else how many of its workers are working, else what the dork itself is doing. */
export function crewStatus(dork: DorkView, workers: Worker[]): string {
  if (dork.needsAttention || workers.some((w) => w.needsAttention)) return 'Needs you'
  const working = workers.filter((w) => w.state === 'working' || w.state === 'creating').length
  if (working) return `${working} ${working === 1 ? 'worker' : 'workers'} working`
  if (dork.state === 'working' || dork.state === 'creating' || dork.state === 'waking') return 'Working'
  return dork.state === 'error' ? 'Ran into a problem' : 'Idle'
}

/**
 * The top bar of a dork's thread (docs/crew.md): its face, name and status centred over the conversation, 48px like the pages' headers.
 * It is the same with its details open or hidden; `actions` (the button that brings the details back) sit at the right end. The bar
 * moves the window in the desktop app; the name and status are not controls, so dragging works across them.
 */
export function DorkHeader({ dork, actions }: { dork: DorkView; actions?: React.ReactNode }) {
  const all = useDorks(false)
  const workers = (all ?? []).filter((d) => d.parentId === dork.id)
  const { open, isMobile } = useSidebar()
  return (
    // The side columns are equal, so the middle stays centred whatever the right end holds. With the sidebar hidden, the title bar's
    // floating controls (AppFrame) sit over the bar's start: both sides leave room for them, so the middle stays centred.
    <header
      data-tauri-drag-region="deep"
      data-dork-header
      aria-label={`${dork.title}, ${crewStatus(dork, workers)}`}
      className="grid h-12 shrink-0 grid-cols-[minmax(2.5rem,1fr)_minmax(0,auto)_minmax(2.5rem,1fr)] items-center pr-3 pl-3"
      style={!open || isMobile ? { paddingInline: TITLEBAR_CONTROLS_END } : undefined}
    >
      <span aria-hidden />
      <div data-tauri-drag-region="deep" className="flex min-w-0 items-center justify-center gap-2.5">
        <DorkFace size={24} seed={faceSeedOf(dork)} state={dorkIconState(dork.state)} className="shrink-0" />
        <span data-tauri-drag-region="deep" className="flex min-w-0 items-baseline gap-2">
          <span className="min-w-0 truncate text-sm font-medium" title={dork.title}>
            {dork.title}
          </span>
          <span className="shrink-0 text-xs text-muted-foreground" data-testid="dork-status">
            {crewStatus(dork, workers)}
          </span>
        </span>
      </div>
      <div className="flex items-center justify-end">{actions}</div>
    </header>
  )
}
