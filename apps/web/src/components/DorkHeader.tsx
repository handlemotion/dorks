import { useSidebar } from '@dorks/ui/sidebar'
import { DorkFace } from './DorkFace'
import { dorkIconState } from './DorkIcon'
import type { DorkView } from './SessionChat'
import { TITLEBAR_CONTROLS_END } from './WindowControls'
import { faceSeedOf } from '../lib/faceSeed'

/**
 * The top bar of a dork's thread (docs/crew.md): its face and name in a solid pill, centred over the conversation, 48px like the pages'
 * headers. It floats over the top of the transcript, which scrolls under it with no band behind it (the pill's own fill is what hides
 * the messages that pass beneath). Nothing else: its status lives in the sidebar and the details. It is the same with its details open or hidden; `actions` (the
 * button that brings the details back) sit at the right end. The bar moves the window in the desktop app; the pill is not a control, so
 * dragging works across it.
 */
export function DorkHeader({ dork, actions }: { dork: DorkView; actions?: React.ReactNode }) {
  const { open, isMobile } = useSidebar()
  return (
    // The side columns are equal, so the middle stays centred whatever the right end holds. With the sidebar hidden, the title bar's
    // floating controls (AppFrame) sit over the bar's start: both sides leave room for them, so the middle stays centred.
    <header
      data-tauri-drag-region="deep"
      data-dork-header
      aria-label={dork.title}
      className="absolute inset-x-0 top-0 z-20 grid h-12 grid-cols-[minmax(2.5rem,1fr)_minmax(0,auto)_minmax(2.5rem,1fr)] items-center pr-3 pl-3"
      style={!open || isMobile ? { paddingInline: TITLEBAR_CONTROLS_END } : undefined}
    >
      <span aria-hidden />
      {/* The card's own surface (white in light, the raised dark in dark) with the hairline border; flat, no shadow. */}
      <div data-tauri-drag-region="deep" data-dork-pill className="flex h-8 min-w-0 items-center justify-center gap-2 rounded-full border border-(--card-edge) bg-(--page-fill) pr-3.5 pl-1">
        <DorkFace fill="none" size={24} seed={faceSeedOf(dork)} state={dorkIconState(dork.state, { resizing: !!dork.resizing })} className="shrink-0" />
        <span className="min-w-0 truncate text-sm font-medium" title={dork.title}>
          {dork.title}
        </span>
      </div>
      <div className="flex items-center justify-end">{actions}</div>
    </header>
  )
}
