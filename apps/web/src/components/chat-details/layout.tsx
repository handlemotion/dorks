import { useEffect, useState, type ReactNode } from 'react'
import { useDefaultLayout, usePanelRef } from 'react-resizable-panels'
import { PanelLeftIcon } from 'lucide-react'
import { usePhoneThread } from '../../phone/context'
import { Button } from '@dorks/ui/button'
import { PanelResizeHandle } from '@dorks/ui/panel-resize-handle'
import { ResizablePanel, ResizablePanelGroup } from '@dorks/ui/resizable'
import { BAR_BUTTON } from '../PreviewBrowser'
import { Tip } from '../Tip'

/** The hide/show buttons: 30px, like the tabs, with the tabs' hover. */
const ACTION = BAR_BUTTON

/** A page on the window's solid fill: 12px corners, an 8% hairline and the page's own solid fill (styles.css). */
export const PAGE_CARD = 'min-h-0 overflow-hidden rounded-[12px] border border-(--card-edge) bg-(--page-fill)'

const OPEN_KEY = 'dorks.chat-details-open'

/** Whether Chat details is shown beside a chat, remembered per browser. Open by default. */
export function useDetailsOpen() {
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem(OPEN_KEY) !== '0'
    } catch {
      return true
    }
  })
  const set = (next: boolean) => {
    setOpen(next)
    try {
      localStorage.setItem(OPEN_KEY, next ? '1' : '0')
    } catch {
      /* private mode: keep it in memory */
    }
  }
  return [open, set] as const
}

/**
 * The chat header's button that brings Chat details back. Wide windows only, like the panel itself. It sits exactly where the hide
 * button was (9px from the window's right edge, centred on the 24px line), so the toggle does not jump.
 */
export function ShowDetailsButton({ onClick, phone }: { onClick: () => void; phone?: boolean }) {
  return (
    <Tip label="Show chat details">
      <Button variant="ghost" size="icon-sm" className={`-mr-[3px] ${phone ? '' : 'hidden lg:inline-flex'} ${ACTION}`} aria-label="Show chat details" onClick={onClick}>
        <PanelLeftIcon className="rotate-180" />
      </Button>
    </Tip>
  )
}

/** Whether the window is wide enough for Chat details beside the chat (Tailwind's `lg`). */
export function useWide() {
  const query = '(min-width: 1024px)'
  const [wide, setWide] = useState(() => window.matchMedia(query).matches)
  useEffect(() => {
    const m = window.matchMedia(query)
    const on = () => setWide(m.matches)
    m.addEventListener('change', on)
    return () => m.removeEventListener('change', on)
  }, [])
  return wide
}

/**
 * The chat and, when given and the window is wide, Chat details beside it in a resizable split (react-resizable-panels, through
 * shadcn's Resizable). The split is remembered. The divider is Chat details' own full-height hairline; the handle sits on it.
 */
const DETAILS_WIDTH = 688
/** A dork's details: its profile and the sessions it runs, beside its message thread (docs/modes.md, "Dorks"). Wide enough to read a worker's chat and a pull request's tabs on first open; a width the owner dragged to is kept, and the panel still stops at its minimum and at the chat's own. */
const DORK_DETAILS_WIDTH = 500

export function ChatSplit({ details, narrow, children }: { details?: ReactNode; narrow?: boolean; children: ReactNode }) {
  const wide = useWide()
  // Start from the wider default because v7 stored the narrow default alongside custom widths. A dork's split is remembered apart.
  const layout = useDefaultLayout({ id: narrow ? 'dorks.dork-split.v1' : 'dorks.chat-split.v8', storage: localStorage })
  const width = narrow ? DORK_DETAILS_WIDTH : DETAILS_WIDTH
  const panel = usePanelRef()
  if (!details || !wide) return <div className="flex min-h-0 min-w-0 flex-1">{children}</div>
  return (
    <ResizablePanelGroup
      resizeTargetMinimumSize={{ fine: 24, coarse: 37 }}
      orientation="horizontal"
      className="min-h-0 flex-1"
      defaultLayout={layout.defaultLayout}
      onLayoutChanged={layout.onLayoutChanged}
    >
      <ResizablePanel id="chat" minSize={360}>
        {/* A dork's thread is the page's card on its own; its details sit on the window's material beside it (as omni's right panels). */}
        {narrow ? (
          <div data-own-card className={`flex h-full min-w-0 ${PAGE_CARD}`}>
            {children}
          </div>
        ) : (
          <div className="flex h-full min-w-0">{children}</div>
        )}
      </ResizablePanel>
      {/* Start below the header so the resize target leaves the toolbar buttons clickable. */}
      <PanelResizeHandle aria-label="Resize chat and details" className="mt-12 w-0 bg-transparent" onReset={() => panel.current?.resize(width)} />
      <ResizablePanel id="details" panelRef={panel} defaultSize={width} minSize={340} groupResizeBehavior="preserve-pixel-size">
        {details}
      </ResizablePanel>
    </ResizablePanelGroup>
  )
}

export function useThreadDetails() {
  const [desktopOpen, setDesktopOpen] = useDetailsOpen()
  // The phone has no header: Chat details' tab bar is its only tab row, always up, with the chat as its first tab.
  const [, setPhoneOpen] = useState(false)
  const phone = usePhoneThread()
  const wide = useWide()
  return { phone, hasDetails: wide || phone, detailsOpen: phone ? true : desktopOpen, setDetailsOpen: phone ? setPhoneOpen : setDesktopOpen }
}

export function ThreadLayout({ phone, details, open, narrow, children }: { phone: boolean; details?: ReactNode; open: boolean; narrow?: boolean; children: ReactNode }) {
  if (!phone)
    return (
      <ChatSplit details={details} narrow={narrow}>
        {children}
      </ChatSplit>
    )
  // Details already hold the chat as their first tab (a dork's details, and a chat still loading, have none and show the chat alone).
  return <ChatSplit>{details && open ? details : children}</ChatSplit>
}
