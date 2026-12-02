import { useEffect, useState, type ReactNode } from 'react'
import { useDefaultLayout, usePanelRef } from 'react-resizable-panels'
import { PanelLeftIcon } from 'lucide-react'
import { Dialog, DialogContent, DialogTitle } from '@dorks/ui/dialog'
import { usePhoneThread } from '../../phone/context'
import { Button } from '@dorks/ui/button'
import { PanelResizeHandle } from '@dorks/ui/panel-resize-handle'
import { ResizablePanel, ResizablePanelGroup } from '@dorks/ui/resizable'
import { BAR_BUTTON } from '../PreviewBrowser'
import { Tip } from '../Tip'

/** The hide/show buttons: 30px, like the tabs, with the tabs' hover. */
const ACTION = BAR_BUTTON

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
const CHAT_WIDTH = 600

export function ChatSplit({ details, children }: { details?: ReactNode; children: ReactNode }) {
  const wide = useWide()
  const layout = useDefaultLayout({ id: 'dorks.chat-split.v6', storage: localStorage })
  const chat = usePanelRef()
  if (!details || !wide) return <div className="flex min-h-0 min-w-0 flex-1">{children}</div>
  return (
    <ResizablePanelGroup
      resizeTargetMinimumSize={{ fine: 24, coarse: 37 }}
      orientation="horizontal"
      className="min-h-0 flex-1"
      defaultLayout={layout.defaultLayout}
      onLayoutChanged={layout.onLayoutChanged}
    >
      {/* The chat is 600px by default and keeps its width when the window resizes; Chat details takes everything else. */}
      <ResizablePanel id="chat" panelRef={chat} defaultSize={CHAT_WIDTH} minSize={360} groupResizeBehavior="preserve-pixel-size">
        <div className="flex h-full min-w-0">{children}</div>
      </ResizablePanel>
      {/* Start below the header so the resize target leaves the toolbar buttons clickable. */}
      <PanelResizeHandle aria-label="Resize chat and details" className="mt-12 w-0 bg-transparent" onReset={() => chat.current?.resize(CHAT_WIDTH)} />
      <ResizablePanel id="details" minSize={360}>
        {details}
      </ResizablePanel>
    </ResizablePanelGroup>
  )
}

export function useThreadDetails() {
  const [desktopOpen, setDesktopOpen] = useDetailsOpen()
  const [phoneOpen, setPhoneOpen] = useState(false)
  const phone = usePhoneThread()
  const wide = useWide()
  return { phone, hasDetails: wide || phone, detailsOpen: phone ? phoneOpen : desktopOpen, setDetailsOpen: phone ? setPhoneOpen : setDesktopOpen }
}

export function ThreadLayout({ phone, details, open, onOpen, children }: { phone: boolean; details?: ReactNode; open: boolean; onOpen: (open: boolean) => void; children: ReactNode }) {
  if (!phone) return <ChatSplit details={details}>{children}</ChatSplit>
  return (
    <>
      <ChatSplit>{children}</ChatSplit>
      <Dialog open={open} onOpenChange={onOpen}>
        <DialogContent showCloseButton={false} className="inset-0 flex h-full max-h-none w-full max-w-none! translate-none flex-col rounded-none! p-0!">
          <DialogTitle className="sr-only">Chat details</DialogTitle>
          {details}
        </DialogContent>
      </Dialog>
    </>
  )
}
