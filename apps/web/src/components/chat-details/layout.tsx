import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { useDefaultLayout, usePanelRef } from 'react-resizable-panels'
import { Link } from '@tanstack/react-router'
import { IconSidebarHiddenRightWide } from '@dorks/ui/icons'
import { usePhoneThread } from '../../phone/context'
import { Button } from '@dorks/ui/button'
import { PanelResizeHandle } from '@dorks/ui/panel-resize-handle'
import { ResizablePanel, ResizablePanelGroup } from '@dorks/ui/resizable'
import { BAR_BUTTON } from '../PreviewBrowser'
import { Tip } from '../Tip'

/** The hide/show buttons: 30px, like the tabs, with the tabs' hover. */
const ACTION = BAR_BUTTON

/** A full-height page section on the page's own solid fill (styles.css). */
export const PAGE_CARD = 'min-h-0 overflow-hidden bg-(--page-fill)'

/** How far each card in a stack is inset from the one beneath it (px), so a sliver of that card shows on the left. */
export const STACK_STEP = 14

/**
 * A page that sits on top of the card(s) it was opened from, like stacked drawers: a worker opened full width from its dork. Each
 * card beneath is drawn full height behind it and is a link back to it; the card on top is inset one step per card beneath, so a sliver
 * of each shows on the left (card n is inset n steps, so it stacks deeper). Same radius, hairline and shadow as any page card, one step
 * above. It slides in from the right (styles.css; not under reduced motion).
 */
export function StackedCard({ under, children }: { under: { id: string; title: string }[]; children: ReactNode }) {
  return (
    <div data-card-stack className="relative flex min-h-0 min-w-0 flex-1">
      {under.map((card, i) => (
        <Link
          key={card.id}
          to="/dorks"
          search={{ dork: card.id }}
          data-stack-under
          aria-label={`Back to ${card.title}`}
          title={`Back to ${card.title}`}
          className="absolute inset-y-0 right-0 rounded-[12px] border border-(--card-edge) bg-(--page-fill) transition-colors hover:bg-muted"
          style={{ left: i * STACK_STEP }}
        />
      ))}
      <div data-own-card className={`relative flex min-w-0 flex-1 flex-col ${PAGE_CARD}`} style={{ marginLeft: under.length * STACK_STEP }}>
        {children}
      </div>
    </div>
  )
}

const OPEN_KEY = 'dorks.chat-details-open'
const SESSION_OPEN_KEY = 'dorks.chat-details-open.v2.'

function readDetailsOpen(sessionId?: string): boolean | null {
  try {
    const raw = localStorage.getItem(sessionId ? SESSION_OPEN_KEY + sessionId : OPEN_KEY)
    if (raw === '1') return true
    if (raw === '0') return false
    return null
  } catch {
    return null
  }
}

/**
 * Whether Chat details is shown beside a chat, remembered per session (or per browser when no `sessionId` is given).
 * New worker chats start closed (`defaultOpen = false`) and open when the agent opens a PR, preview or computer, or when the user asks.
 */
export function useDetailsOpen(sessionId?: string, defaultOpen = false) {
  const [saved, setSaved] = useState<boolean | null>(() => readDetailsOpen(sessionId))
  const [loadedFor, setLoadedFor] = useState(sessionId)
  if (loadedFor !== sessionId) {
    setLoadedFor(sessionId)
    setSaved(readDetailsOpen(sessionId))
  }
  const set = useCallback(
    (next: boolean) => {
      setSaved(next)
      try {
        localStorage.setItem(sessionId ? SESSION_OPEN_KEY + sessionId : OPEN_KEY, next ? '1' : '0')
      } catch {
        /* private mode: keep it in memory */
      }
    },
    [sessionId],
  )
  return [saved ?? defaultOpen, set] as const
}

/**
 * The chat header's button that brings Chat details back. Wide windows only, like the panel itself. It sits exactly where the hide
 * button was (28px wide, 10px from the window's right edge), so the toggle does not jump.
 */
export function ShowDetailsButton({ onClick, phone }: { onClick: () => void; phone?: boolean }) {
  return (
    <Tip label="Show chat details">
      <Button variant="ghost" size="icon-sm" className={`-mr-[2px] -ml-0.5 ${phone ? '' : 'hidden lg:inline-flex'} ${ACTION} size-7!`} aria-label="Show chat details" onClick={onClick}>
        <IconSidebarHiddenRightWide className="size-[18px]" />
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
const DETAILS_WIDTH = 584
/** The default before it was narrowed: a split still at it moves to the new default once (`useNarrowedDefault`). */
const OLD_DETAILS_WIDTH = 688
const NARROWED_KEY = 'dorks.chat-split.narrowed'
/** A dork's Details: one narrow panel of facts beside its message thread (docs/modes.md, "Dorks"), as it opened before PR tabs widened it. */
const DORK_DETAILS_WIDTH = 420

export function ChatSplit({ details, narrow, children }: { details?: ReactNode; narrow?: boolean; children: ReactNode }) {
  const wide = useWide()
  // Start from the wider default because v7 stored the narrow default alongside custom widths. A dork's split is remembered apart (v2: 420 wide).
  const layout = useDefaultLayout({ id: narrow ? 'dorks.dork-split.v2' : 'dorks.chat-split.v8', storage: localStorage })
  const width = narrow ? DORK_DETAILS_WIDTH : DETAILS_WIDTH
  const panel = usePanelRef()
  useNarrowedDefault(panel, Boolean(details) && wide && !narrow)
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
        {/* The chat and its details share the page's one card (a dork's too), split by the details' hairline. */}
        <div className="flex h-full min-w-0">{children}</div>
      </ResizablePanel>
      {/* Start below the header so the resize target leaves the toolbar buttons clickable. */}
      <PanelResizeHandle aria-label="Resize chat and details" className="mt-12 w-0 bg-transparent" onReset={() => panel.current?.resize(width)} />
      <ResizablePanel id="details" panelRef={panel} defaultSize={width} minSize={340} groupResizeBehavior="preserve-pixel-size">
        {details}
      </ResizablePanel>
    </ResizablePanelGroup>
  )
}

/**
 * The split remembers its width even when nobody dragged it, so a narrower default alone would reach no one who has opened a chat.
 * Once per browser, a worker's details still at the old default take the new one; a width the reader set by hand is left alone.
 */
function useNarrowedDefault(panel: ReturnType<typeof usePanelRef>, on: boolean) {
  useEffect(() => {
    if (!on || localStorage.getItem(NARROWED_KEY)) return
    // After the group has laid its panels out.
    const frame = requestAnimationFrame(() => {
      const size = panel.current?.getSize().inPixels
      if (!size) return
      if (Math.abs(size - OLD_DETAILS_WIDTH) <= 2) panel.current?.resize(DETAILS_WIDTH)
      localStorage.setItem(NARROWED_KEY, '1')
    })
    return () => cancelAnimationFrame(frame)
  }, [on, panel])
}

export function useThreadDetails(sessionId?: string, defaultOpen = false) {
  const [desktopOpen, setDesktopOpen] = useDetailsOpen(sessionId, defaultOpen)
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
