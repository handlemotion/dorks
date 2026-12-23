import type { CSSProperties, ReactNode } from 'react'
import { FluidHoverHighlight } from '@dorks/ui/fluid-hover-highlight'
import { cn } from '@dorks/ui/cn'
import { Sidebar, SidebarTrigger, useSidebar } from '@dorks/ui/sidebar'
import { useRowHover } from './useRowHover'
import { SIDEBAR_ICON_BUTTON } from './sidebarChrome'
import { HistoryButtons, TITLEBAR_AFTER_TOGGLE, WEB_CHROME } from './WindowControls'

/**
 * The one sidebar, whatever it lists: the app's sessions or the settings pages. A 48px title bar (the traffic lights and the floating
 * toggle over its start, back and forward and then `actions` at its end), then the scrolling body under one springing hover fill, then the foot.
 * In a browser the title bar is the sidebar's first row instead: `lead` at its start, hugging its content, and the toggle at its end. It is
 * 42px there, its content still centred on the page header's line (24px), so the next row follows 2px below like any other.
 * `data-app-sidebar` gives it the sidebar's solid fill, selection and hover (styles.css).
 * It sits in a resizable panel (see AppFrame); on phones it is shadcn's sheet.
 */
export function SidebarShell({ children, lead, footer, actions, rowRadius = 6 }: { children: ReactNode; lead?: ReactNode; footer?: ReactNode; actions?: ReactNode; rowRadius?: number }) {
  const { isMobile, open } = useSidebar()
  // Peeking over the page (AppFrame), the floating toggle stays under the pointer at the start of the bar, so the bar starts after it.
  const docked = isMobile || open
  const hover = useRowHover()
  return (
    <Sidebar collapsible={isMobile ? 'offcanvas' : 'none'} className={isMobile ? undefined : 'h-full w-full'}>
      <div data-app-sidebar className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden text-foreground">
        <div
          data-tauri-drag-region="deep"
          className={cn('flex h-12 shrink-0 items-center gap-0.5 pr-1.5', WEB_CHROME && 'h-[42px] pt-[6px]')}
          style={{ paddingLeft: isMobile || (WEB_CHROME && docked) ? 6 : TITLEBAR_AFTER_TOGGLE }}
        >
          {WEB_CHROME && lead}
          <div data-tauri-drag-region className="h-full min-w-2 flex-1" />
          {!WEB_CHROME && !isMobile && <HistoryButtons />}
          {actions}
          {WEB_CHROME && docked && <SidebarTrigger className={SIDEBAR_ICON_BUTTON} />}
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
