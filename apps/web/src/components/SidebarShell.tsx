import type { CSSProperties, ReactNode } from 'react'
import { FluidHoverHighlight } from '@dorks/ui/fluid-hover-highlight'
import { Sidebar, useSidebar } from '@dorks/ui/sidebar'
import { useRowHover } from './useRowHover'
import { HistoryButtons, TITLEBAR_AFTER_TOGGLE } from './WindowControls'

/**
 * The one sidebar, whatever it lists: the app's sessions or the settings pages. A 48px title bar (the traffic lights and the floating
 * toggle over its start, back and forward and then `actions` at its end), then the scrolling body under one springing hover fill, then the foot.
 * `data-app-sidebar` gives it the sidebar's fill, selection and hover (styles.css) and, docked in the Mac app, the window's glass.
 * It sits in a resizable panel (see AppFrame); on phones it is shadcn's sheet.
 */
export function SidebarShell({ children, footer, actions, rowRadius = 6 }: { children: ReactNode; footer?: ReactNode; actions?: ReactNode; rowRadius?: number }) {
  const { isMobile } = useSidebar()
  const hover = useRowHover()
  return (
    <Sidebar collapsible={isMobile ? 'offcanvas' : 'none'} className={isMobile ? undefined : 'h-full w-full'}>
      <div data-app-sidebar className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden text-foreground">
        <div data-tauri-drag-region="deep" className="flex h-12 shrink-0 items-center gap-0.5 pr-1.5" style={{ paddingLeft: isMobile ? 6 : TITLEBAR_AFTER_TOGGLE }}>
          <div data-tauri-drag-region className="h-full min-w-2 flex-1" />
          {!isMobile && <HistoryButtons />}
          {actions}
        </div>
        {/* The hover fill takes its rows' corners: 6px for the settings pages' rows, rounder for the dorks' two-line rows. */}
        <div ref={hover.containerRef} className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden px-1.5 pb-1.5" style={{ '--sidebar-row-radius': `${rowRadius}px` } as CSSProperties}>
          <FluidHoverHighlight className="z-0 rounded-(--sidebar-row-radius) bg-(--app-sidebar-hover)" rect={hover.rect} session={hover.session} />
          <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-x-hidden overflow-y-auto overscroll-y-none">{children}</div>
          {footer && <div className="flex shrink-0 flex-col gap-2 pt-1.5">{footer}</div>}
        </div>
      </div>
    </Sidebar>
  )
}
