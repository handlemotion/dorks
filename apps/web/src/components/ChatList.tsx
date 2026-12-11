import type { DorkLocation, DorkMode, DorkState } from '@dorks/shared'
import { Link, useRouter, type RegisteredRouter } from '@tanstack/react-router'
import { move } from '@dnd-kit/helpers'
import { Accessibility, defaultPreset, KeyboardSensor, PointerActivationConstraints, PointerSensor } from '@dnd-kit/dom'
import { DragDropProvider, type DragEndEvent, type DragOverEvent, type DragStartEvent } from '@dnd-kit/react'
import { isSortable, useSortable } from '@dnd-kit/react/sortable'
import { createContext, useContext, useEffect, useRef, useState, type Ref } from 'react'
import { CheckIcon, ChevronDownIcon, ChevronUpIcon, PinIcon } from 'lucide-react'
import { SidebarLayoutContext } from '../lib/sidebarSections'
import { since } from '../lib/time'
import { useDorks } from '@dorks/client/react'
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from '@dorks/ui/context-menu'
import { ChatRowMenuItems } from './ChatActions'
import { useStoredOrder } from '../lib/storedOrder'
import { Tip } from './Tip'
import { dorkIconState, type DorkIconState } from './DorkIcon'
import { DorkFace } from './DorkFace'
import { faceSeedOf } from '../lib/faceSeed'
import { isDork, screenChrome } from '../lib/screenKind'
import { SectionMenuItems } from './DorkSections'
import { SIDEBAR_ROW } from './sidebarChrome'
import { PersonAvatar, useTeamView } from './Teammates'
import type { Person } from '@dorks/client'

/** What the sidebar shows of a chat (a dork). */
export type Chat = {
  /** Dork id, passed through as the `dork` search param of the chat route. */
  id: string
  title: string
  /** `owner/name`; the sidebar groups sessions without a build by repository. */
  repo?: string
  buildId?: string | null
  /** Where it runs: a repository's local sessions are a section of their own (docs/local-dorks.md). Absent: cloud. */
  location?: DorkLocation
  /** Something is moving in this chat. */
  working: boolean
  /** Lifecycle state of the dork: working moves its face, asleep turns it grey, error red. */
  state?: DorkState
  /** True when the dork is waiting on the owner (computer access, build approval, etc.). */
  attention?: boolean
  /** The agent finished a turn the owner has not opened yet: the icon is blue. */
  unread?: boolean
  /** The last thing the agent said (or what it says it is doing), under the title. */
  preview?: string
  /** When something last happened in it, shown at the row's top right. */
  at?: number
  /** A dork (coordinator) shows its emoji instead of the working icon (docs/crew.md). */
  icon?: string
  /** The seed its face is drawn from (the one New dork showed); absent: its id. */
  faceSeed?: string
  mode?: DorkMode
  /** The reader's primary dork (docs/modes.md, "Primary dork"): first in the sidebar, above the pins. */
  primary?: boolean
  /** A worker's coordinator: workers live inside their dork, not in the sidebar. */
  parentId?: string | null
  /** The teammate who started it, on a team server (docs/cloud.md). */
  createdBy?: Person
  /** In a team org: the teammates added to it (docs/cloud.md). */
  people?: Person[]
}

type RoutesByPath = RegisteredRouter['routesByPath']
/** Every route that selects a chat through a `dork` search param, read from the route tree. */
export type ChatRoute = {
  [P in keyof RoutesByPath]: 'dork' extends keyof RoutesByPath[P]['types']['fullSearchSchema'] ? P : never
}[keyof RoutesByPath]

/** A row's last words as plain text: a picture it sent reads "Image", the way a messages app lists one, never its markdown. */
const previewText = (text: string | undefined) =>
  text
    ?.replace(/!\[[^\]]*\]\([^)]*\)/g, ' Image ')
    .replace(/\s+/g, ' ')
    .trim()

/**
 * Pointer: on mouse and pen only movement starts a drag. The default also starts one after a 200ms hold, which turns a slow
 * click into a drag and swallows the navigation. Touch keeps the library's long press so the list still scrolls.
 * Keyboard: Space picks a row up. The default also uses Enter, which would pick the link up instead of following it.
 */

const SENSORS = [
  PointerSensor.configure({
    activationConstraints: (event) =>
      event.pointerType === 'touch' ? [new PointerActivationConstraints.Delay({ value: 250, tolerance: 5 })] : [new PointerActivationConstraints.Distance({ value: 5 })],
  }),
  KeyboardSensor.configure({ keyboardCodes: { ...KeyboardSensor.defaults.keyboardCodes, start: ['Space'] } }),
]

type Source = DragStartEvent['operation']['source']
const titleOf = (source: Source) => (source?.data as Chat | undefined)?.title ?? 'Chat'
const positionOf = (source: Source) => (isSortable(source) ? ` to position ${source.index + 1}` : '')

/** Screen reader announcements that name the chat and its position; the defaults read out raw dork ids. */
const PLUGINS = [
  ...defaultPreset.plugins.filter((plugin) => plugin !== Accessibility),
  Accessibility.configure({
    announcements: {
      dragstart: ({ operation: { source } }: DragStartEvent) => `Picked up ${titleOf(source)}.`,
      dragover: ({ operation: { source } }: DragOverEvent) => `${titleOf(source)} moved${positionOf(source)}.`,
      dragend: ({ operation: { source }, canceled }: DragEndEvent) => (canceled ? `Reordering canceled. ${titleOf(source)} is back in place.` : `${titleOf(source)} dropped${positionOf(source)}.`),
    },
  }),
]

/**
 * Chats the user can reorder by dragging (or Space + arrow keys). The order is remembered per browser under `orderKey`.
 * One provider per list, so a chat cannot be dragged into another list.
 */
export function ChatList({
  chats,
  orderKey,
  to = '/dorks' as ChatRoute,
  activeId,
  onArchive,
  limit,
}: {
  chats: Chat[]
  orderKey: string
  to?: ChatRoute
  /** The chat open in the page. */
  activeId?: string
  /** Archives a chat: the row's hover button and the Archive item of its right-click menu. Without it, neither shows. */
  onArchive?: (id: string) => void
  /** Rows shown before a Show more row (the open chat always shows). Without it, all of them. */
  limit?: number
}) {
  const [order, setOrder] = useStoredOrder(
    orderKey,
    chats.map((c) => c.id),
  )
  const [expanded, setExpanded] = useState(false)
  const byId = new Map(chats.map((c) => [c.id, c]))
  const hidden = limit !== undefined && !expanded ? order.slice(limit).filter((id) => id !== activeId).length : 0
  const shown = hidden ? order.filter((id, i) => i < limit! || id === activeId) : order
  return (
    <DragDropProvider
      sensors={SENSORS}
      plugins={PLUGINS}
      onDragEnd={(event) => {
        if (event.canceled) return
        const next = move(order, event)
        if (next !== order) setOrder(next)
      }}
    >
      {shown.map((id) => (
        <ChatItem key={id} chat={byId.get(id)!} index={order.indexOf(id)} to={to} active={id === activeId} onArchive={onArchive} />
      ))}
      {limit !== undefined && order.length > limit && (
        <button type="button" onClick={() => setExpanded(!expanded)} className={`${SIDEBAR_ROW} text-muted-foreground`}>
          {expanded ? <ChevronUpIcon /> : <ChevronDownIcon />}
          {expanded ? 'Show less' : `Show ${hidden} more`}
        </button>
      )}
    </DragDropProvider>
  )
}

/**
 * A dork's row, 60px, like a conversation in a messages list: its face (DorkAvatar: a DorkFace in its own colours, reading while it
 * works and its title shimmers, eyes closed and grey asleep, red on error), then its name and when it last did something (Needs you
 * while it waits on the owner), and under them its last words and a pin when pinned. A finished turn the owner has not opened yet sets
 * the title in medium weight (regular once read) and the last words in full colour, as in a messages list. Dorks are not only for code, so the row shows no pull requests. The row is active (`data-active`,
 * `aria-current`) while its chat is the one in the URL. Hovering the row shows Mark done at its bottom right (with `onArchive`); a right click
 * opens Pin and Move to (DorkSections), then the chat's menu (ChatActions' ChatRowMenuItems), in the app's own menu.
 */
/**
 * Starts loading a chat before it opens (the client's `prefetchDork`): its rows call it when the pointer rests on them or presses,
 * so the chat opens with its transcript in hand. None outside the app (design demos).
 */
export const ChatPrefetch = createContext<((id: string) => void) | null>(null)

/** How long the pointer rests on a row before its chat loads: moving across the list loads nothing. */
const PREFETCH_REST_MS = 60

/** Pointer and focus handlers that prefetch `id` on intent (rest, press, keyboard focus). */
function usePrefetchIntent(id: string) {
  const prefetch = useContext(ChatPrefetch)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  if (!prefetch) return {}
  const now = () => {
    clearTimeout(timer.current)
    prefetch(id)
  }
  return {
    onPointerEnter: () => {
      clearTimeout(timer.current)
      timer.current = setTimeout(now, PREFETCH_REST_MS)
    },
    onPointerLeave: () => clearTimeout(timer.current),
    onPointerDown: now,
    onFocus: now,
  }
}

function ChatItem({ chat, index, to, active, onArchive }: { chat: Chat; index: number; to: ChatRoute; active: boolean; onArchive?: (id: string) => void }) {
  // `data` feeds announcements; the link is the handle so interactive-element filtering allows row drags.
  const { ref, handleRef, isDragging } = useSortable({ id: chat.id, index, data: chat })
  const [at, setAt] = useState<{ x: number; y: number }>()
  return (
    <ContextMenu>
      <ContextMenuTrigger
        render={<div ref={ref} />}
        onContextMenu={(e) => setAt({ x: e.clientX, y: e.clientY })}
        data-chat-id={chat.id}
        data-dragging={isDragging || undefined}
        className="group/row relative flex min-w-0 data-[dragging]:z-30 data-[dragging]:opacity-60"
      >
        <ChatLink chat={chat} to={to} active={active} linkRef={handleRef} archivable={!!onArchive} />
        {onArchive && (
          <Tip label="Mark done">
            <button type="button" aria-label={`Mark ${chat.title} done`} onClick={() => onArchive(chat.id)} className={`${ROW_BUTTON} right-1`}>
              <CheckIcon aria-hidden className="size-3.5" />
            </button>
          </Tip>
        )}
      </ContextMenuTrigger>
      <ContextMenuContent className="min-w-56">
        <ChatMenuItems chat={chat} to={to} active={active} at={at} sections />
      </ContextMenuContent>
    </ContextMenu>
  )
}

/**
 * A chat's right-click menu, for its row and a dork's ball: a dork's Make primary, Pin and Move to (DorkSections, with `sections`),
 * then the chat's own actions (ChatActions). A worker has no section rows: only dorks are pinned or placed.
 */
export function ChatMenuItems({
  chat,
  to = '/dorks' as ChatRoute,
  active,
  at,
  sections,
}: {
  chat: Chat
  to?: ChatRoute
  active: boolean
  /** Where the menu was opened, for what opens from it. */
  at?: { x: number; y: number }
  sections?: boolean
}) {
  const router = useRouter()
  const link = () => {
    const { href } = router.buildLocation({ to, search: { dork: chat.id } })
    // `createHref` adds the history's own prefix (the `#` of hash routing).
    return new URL(router.history.createHref(href), window.location.origin).href
  }
  return (
    <>
      {sections && isDork(chat) && <SectionMenuItems id={chat.id} primary={chat.primary} />}
      <RowActions id={chat.id} link={link} at={at} active={active} />
    </>
  )
}

function ChatLink({ chat, to, active, linkRef, archivable }: { chat: Chat; to: ChatRoute; active: boolean; linkRef: Ref<HTMLAnchorElement>; archivable: boolean }) {
  const intent = usePrefetchIntent(chat.id)
  const iconState = dorkIconState(chat.state, { working: chat.working, attention: chat.attention, unread: chat.unread })
  const unread = iconState === 'unread'
  const { team, isSelf } = useTeamView()
  // Someone else started it (a teammate, docs/cloud.md): their initials end the title.
  const starter = team && chat.createdBy && !isSelf(chat.createdBy.id) ? chat.createdBy : undefined
  const title = starter ? `${chat.title} · started by ${starter.name}` : chat.title
  const pinned = useContext(SidebarLayoutContext)?.isPinned(chat.id)
  return (
    <Link
      ref={linkRef}
      to={to}
      search={{ dork: chat.id }}
      data-active={active || undefined}
      aria-current={active ? 'page' : undefined}
      // Explicit, so dnd-kit's accessibility plugin does not turn the link into role="button" when the item is sortable.
      role="link"
      draggable={false}
      {...intent}
      data-working={chat.working || undefined}
      title={title}
      className={`${SIDEBAR_ROW} h-[60px] gap-3 rounded-[12px]`}
    >
      <DorkAvatar state={iconState} icon={chat.icon} seed={faceSeedOf(chat)} fill={screenChrome(chat).face} />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex min-w-0 items-center gap-1.5">
          <RowText title={chat.title} starter={starter} working={chat.working} unread={unread} />
          {chat.attention ? (
            <span className="shrink-0 text-xs font-medium text-foreground">Needs you</span>
          ) : (
            chat.at !== undefined && <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{since(chat.at)}</span>
          )}
        </span>
        {/* Room at its end on hover for Mark done, which sits at the row's bottom right. */}
        <span className={`flex h-[18px] min-w-0 items-center gap-1.5 ${archivable ? 'group-hover/row:pr-8' : ''}`}>
          <span className={`min-w-0 flex-1 truncate text-[13px] leading-[18px] ${unread ? 'text-foreground' : 'text-muted-foreground'}`}>{previewText(chat.preview)}</span>
          {pinned && <PinIcon aria-label="Pinned" className="size-3! text-muted-foreground" />}
        </span>
      </span>
    </Link>
  )
}

/**
 * A dork's face in the sidebar (DorkFace): its own colours and mood, reading while it works, eyes closed and grey while it sleeps,
 * red on error. A dork's emoji sits on its lower right corner. A worker's row (a coding session of its own) wears its face alone,
 * without the ball (`fill="none"`, lib/screenKind.ts), as it does on its page.
 */
export function DorkAvatar({ state, icon, seed, fill }: { state: DorkIconState; icon?: string; seed?: string; fill?: 'ball' | 'none' }) {
  return (
    <span className="relative flex size-10 shrink-0 items-center justify-center">
      <DorkFace state={state} seed={seed} size={40} fill={fill} />
      {icon && (
        <span aria-hidden className="absolute -right-1 -bottom-1 flex size-[18px] items-center justify-center rounded-full bg-(--app-sidebar-fill) text-[12px] leading-none">
          {icon}
        </span>
      )}
    </span>
  )
}

/** A row's words after its mark: the title (shimmering while the chat works) and the initials of a teammate who started it. */
function RowText({ title, starter, working, unread }: { title: string; starter?: Chat['createdBy']; working: boolean; unread: boolean }) {
  return (
    <>
      <span className={`mr-auto min-w-0 truncate text-foreground ${unread ? 'font-medium' : 'font-normal'} ${working ? 'status-shimmer title-shimmer' : ''}`}>{title}</span>
      {starter && <PersonAvatar person={starter} size="xs" />}
    </>
  )
}

/** A row's hover button (Mark done): 24px, at the row's bottom right, filled only on hover. */
const ROW_BUTTON =
  'absolute bottom-1.5 z-20 flex size-6 cursor-pointer items-center justify-center rounded-(--control-radius) text-muted-foreground opacity-0 outline-none group-hover/row:opacity-100 hover:bg-foreground/[0.05] hover:text-foreground focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-ring [@media(hover:none)]:hidden'

/** A row's right-click menu: the chat's actions (ChatActions), read from the sidebar's list once the menu opens. */
function RowActions({ id, link, at, active }: { id: string; link: () => string; at?: { x: number; y: number }; active: boolean }) {
  const dork = useDorks(false)?.find((d) => d.id === id)
  return dork ? <ChatRowMenuItems dork={dork} link={link} at={at} active={active} /> : null
}
