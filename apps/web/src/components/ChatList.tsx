import type { DorkLocation, DorkMode, DorkState, SessionPr, SubscriptionView } from '@dorks/shared'
import { Link, useRouter, type RegisteredRouter } from '@tanstack/react-router'
import { move } from '@dnd-kit/helpers'
import { Accessibility, defaultPreset, KeyboardSensor, PointerActivationConstraints, PointerSensor } from '@dnd-kit/dom'
import { DragDropProvider, type DragEndEvent, type DragOverEvent, type DragStartEvent } from '@dnd-kit/react'
import { isSortable, useSortable } from '@dnd-kit/react/sortable'
import { createContext, useContext, useEffect, useRef, useState, type Ref } from 'react'
import { CheckIcon, ChevronDownIcon, ChevronUpIcon, GitCompareArrowsIcon, LoaderCircleIcon, PinIcon } from 'lucide-react'
import { SidebarLayoutContext } from '../lib/sidebarSections'
import { since } from '../lib/time'
import { useDorks } from '@dorks/client/react'
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from '@dorks/ui/context-menu'
import { ChatRowMenuItems } from './ChatActions'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@dorks/ui/hover-card'
import { useStoredOrder } from '../lib/storedOrder'
import { Tip } from './Tip'
import { ATTENTION_COLOR, UNREAD_COLOR, dorkIconState, type DorkIconState } from './DorkIcon'
import { DorkFace } from './DorkFace'
import { SectionMenuItems } from './DorkSections'
import { SIDEBAR_ROW } from './sidebarChrome'
import { PrIcon, prStatus } from './PrStatus'
import { STAGE_ICON } from './ShipCard'
import { PersonAvatar, useTeamView } from './Teammates'
import type { Person } from '@dorks/client'

export type PrState = SubscriptionView['state']

/** One of a chat's pull requests in the sidebar; `state` is absent until the server has looked at it. */
export type ChatPr = Omit<SessionPr, 'repo' | 'url' | 'state'> & { url?: string; state?: PrState }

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
  /** Lifecycle state of the dork, used to distinguish working (animated grey), unread (blue), awake (still grey) and asleep (grey outline). */
  state?: DorkState
  /** True when the dork is waiting on the owner (computer access, build approval, etc.). */
  attention?: boolean
  /** The agent finished a turn the owner has not opened yet: the icon is blue. */
  unread?: boolean
  /** The chat's pull requests, oldest first. */
  prs?: ChatPr[]
  /** The last thing the agent said (or what it says it is doing), under the title. */
  preview?: string
  /** When something last happened in it, shown at the row's top right. */
  at?: number
  /** A dork (coordinator) shows its emoji instead of the working icon (docs/crew.md). */
  icon?: string
  mode?: DorkMode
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

/** Room for the PRs (and the conflict mark or the spinner) at the right edge, and for the archive button beside them on hover. Literal, for Tailwind. */
function rowPad(hasPrs: boolean, marked: boolean, archivable: boolean) {
  // On hover Mark done takes the row's right edge when the row can be archived.
  if (!hasPrs) return archivable ? 'group-hover/row:pr-8' : ''
  if (marked) return archivable ? 'pr-16 group-hover/row:pr-[5.5rem]' : 'pr-16'
  return archivable ? 'pr-12 group-hover/row:pr-[4.5rem]' : 'pr-12'
}

/**
 * A dork's row, 60px, like a conversation in a messages list: its face (DorkAvatar, which is also its status: a DorkFace in its own
 * colours, reading while it works and its title shimmers, wide-eyed with an amber dot while it waits on the owner, grinning with a blue
 * dot while a finished turn is unread, smiling once read, eyes closed and grey asleep), then its name and when it last did something, and under them its last words
 * and a pin when pinned. The bottom right shows the chat's pull requests (`PrBadge`) and a spinner while a merge is shipping;
 * hovering them lists the PRs and the checks still running. The row is active (`data-active`, `aria-current`) while its chat is the
 * one in the URL. Hovering the row shows Mark done at its bottom right (with `onArchive`; the PRs move left of it); a right click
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
  const router = useRouter()
  const prs = chat.prs ?? []
  const shipping = prs.some((p) => p.ship?.status === 'watching')
  const conflict = prs.some((p) => p.state === 'open' && p.conflict)
  const [at, setAt] = useState<{ x: number; y: number }>()
  const pad = rowPad(prs.length > 0, shipping || conflict, !!onArchive)
  const link = () => {
    const { href } = router.buildLocation({ to, search: { dork: chat.id } })
    // `createHref` adds the history's own prefix (the `#` of hash routing).
    return new URL(router.history.createHref(href), window.location.origin).href
  }
  return (
    <ContextMenu>
      <ContextMenuTrigger
        render={<div ref={ref} />}
        onContextMenu={(e) => setAt({ x: e.clientX, y: e.clientY })}
        data-chat-id={chat.id}
        data-dragging={isDragging || undefined}
        className="group/row relative flex min-w-0 data-[dragging]:z-30 data-[dragging]:opacity-60"
      >
        <ChatLink chat={chat} to={to} active={active} linkRef={handleRef} rowPadding={pad} />
        {prs.length > 0 && (
          <PrBadge prs={prs} shipping={shipping} conflict={conflict} className={onArchive ? 'group-hover/row:right-8' : ''} onClick={() => void router.navigate({ to, search: { dork: chat.id } })} />
        )}
        {onArchive && (
          <Tip label="Mark done">
            <button type="button" aria-label={`Mark ${chat.title} done`} onClick={() => onArchive(chat.id)} className={`${ROW_BUTTON} right-1`}>
              <CheckIcon aria-hidden className="size-3.5" />
            </button>
          </Tip>
        )}
      </ContextMenuTrigger>
      <ContextMenuContent className="min-w-56">
        <SectionMenuItems id={chat.id} />
        <RowActions id={chat.id} link={link} at={at} active={active} />
      </ContextMenuContent>
    </ContextMenu>
  )
}

function ChatLink({ chat, to, active, linkRef, rowPadding }: { chat: Chat; to: ChatRoute; active: boolean; linkRef: Ref<HTMLAnchorElement>; rowPadding: string }) {
  const intent = usePrefetchIntent(chat.id)
  const iconState = dorkIconState(chat.state, { working: chat.working, attention: chat.attention, unread: chat.unread })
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
      className={`${SIDEBAR_ROW} h-[60px] gap-3`}
    >
      <DorkAvatar state={iconState} icon={chat.icon} seed={chat.id} />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex min-w-0 items-center gap-1.5">
          <RowText title={chat.title} starter={starter} working={chat.working} />
          {chat.at !== undefined && <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{since(chat.at)}</span>}
        </span>
        {/* Room at its end for the PRs and Mark done, which sit at the row's bottom right. */}
        <span className={`flex h-[18px] min-w-0 items-center gap-1.5 ${rowPadding}`}>
          <span className="min-w-0 flex-1 truncate text-[13px] leading-[18px] text-muted-foreground">{chat.preview}</span>
          {pinned && <PinIcon aria-label="Pinned" className="size-3! text-muted-foreground" />}
        </span>
      </span>
    </Link>
  )
}

/** The status dot on a face's upper right: blue while a finished turn is unread, amber while the dork waits on the owner. */
const STATUS_DOT: Partial<Record<DorkIconState, string>> = { unread: UNREAD_COLOR, attention: ATTENTION_COLOR, asking: ATTENTION_COLOR }

/**
 * A dork's face in the sidebar, which is also its status (DorkFace): its own colours, with an expression for the state, reading while
 * it works, grinning while a finished turn is unread, wide-eyed while it waits on the owner, eyes closed and grey while it sleeps. A
 * blue or amber dot on the upper right marks unread and attention. A nerd's emoji sits on its lower right corner.
 */
export function DorkAvatar({ state, icon, seed }: { state: DorkIconState; icon?: string; seed?: string }) {
  const dot = STATUS_DOT[state]
  return (
    <span className="relative flex size-10 shrink-0 items-center justify-center">
      <DorkFace state={state} seed={seed} size={40} />
      {dot && <span aria-hidden className="absolute -top-0.5 -right-0.5 size-3 rounded-full ring-2 ring-(--app-sidebar-fill)" style={{ backgroundColor: dot }} />}
      {icon && (
        <span aria-hidden className="absolute -right-1 -bottom-1 flex size-[18px] items-center justify-center rounded-full bg-(--app-sidebar-fill) text-[12px] leading-none">
          {icon}
        </span>
      )}
    </span>
  )
}

/** A row's words after its mark: the title (shimmering while the chat works) and the initials of a teammate who started it. */
function RowText({ title, starter, working }: { title: string; starter?: Chat['createdBy']; working: boolean }) {
  return (
    <>
      <span className={`mr-auto min-w-0 truncate font-medium text-foreground ${working ? 'status-shimmer title-shimmer' : ''}`}>{title}</span>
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

/** The PR whose colour stands for the chat: an open one first (there is still work in flight), else the newest. */
export function leadPr(prs: ChatPr[]): ChatPr | undefined {
  return prs.findLast((p) => p.state === 'open') ?? prs.at(-1)
}

/**
 * A chat's pull requests at its row's right edge: `#227` for one, `3` and the PR icon for several, coloured by `leadPr` (open
 * green, merged violet, closed red), led by a red conflict mark while an open one has merge conflicts, then a spinner while a merge
 * is shipping. Hovering lists every PR with its state, a conflicting one marked, and under a shipping one the checks its merge set off.
 */
function PrBadge({ prs, shipping, conflict, className, onClick }: { prs: ChatPr[]; shipping: boolean; conflict: boolean; className: string; onClick: () => void }) {
  const lead = leadPr(prs)
  const status = prStatus(lead?.state)
  const ref = useRef<HTMLSpanElement>(null)
  // Beside the sidebar, not over the row: from the badge past the row's end (and the archive button there) and the sidebar's 6px gutter.
  const pastRow = () => {
    const badge = ref.current?.getBoundingClientRect()
    const row = ref.current?.closest('[data-chat-id]')?.getBoundingClientRect()
    return badge && row ? row.right - badge.right + 14 : 10
  }
  const label = `${prs.length === 1 ? `Pull request #${prs[0].number}` : `${prs.length} pull requests`}${conflict ? ', merge conflicts' : ''}${shipping ? ', shipping' : ''}`
  return (
    <HoverCard>
      <HoverCardTrigger
        delay={150}
        closeDelay={100}
        render={
          <span
            ref={ref}
            role="button"
            aria-label={label}
            data-pr={lead?.state}
            data-conflict={conflict || undefined}
            data-testid="chat-prs"
            onClick={onClick}
            className={`absolute right-2 bottom-1.5 z-20 flex h-6 cursor-pointer items-center gap-1.5 text-xs tabular-nums ${className}`}
          />
        }
      >
        {conflict && <GitCompareArrowsIcon aria-hidden className="size-3 text-red-600 dark:text-red-400" />}
        {prs.length === 1 ? (
          <span className={status.className}>#{prs[0].number}</span>
        ) : (
          <span className={`flex items-center gap-0.5 ${status.className}`}>
            {prs.length}
            <status.Icon aria-hidden className="size-3" />
          </span>
        )}
        {shipping && <LoaderCircleIcon aria-hidden className="size-3 animate-spin text-muted-foreground motion-reduce:animate-none" />}
      </HoverCardTrigger>
      <HoverCardContent
        side="right"
        align="center"
        sideOffset={pastRow}
        data-testid="chat-prs-card"
        className="w-max max-w-80 min-w-56 rounded-(--control-radius) border border-surface-line bg-surface p-1 text-sm text-foreground ring-0 dark:border-border"
      >
        <ul className="flex min-w-0 flex-col">
          {prs.toReversed().map((pr) => (
            <li key={pr.url ?? pr.number} className="flex min-w-0 flex-col">
              <a
                href={pr.url}
                target="_blank"
                rel="noreferrer"
                className="flex h-7 min-w-0 items-center gap-2 rounded-[4px] px-2 outline-none hover:bg-foreground/[0.05] focus-visible:outline-2 focus-visible:outline-ring"
              >
                <PrIcon state={pr.state} className="size-3.5 shrink-0" />
                <span className="min-w-0 flex-1 truncate">{pr.title ?? `Pull request #${pr.number}`}</span>
                {pr.state === 'open' && pr.conflict && (
                  <Tip label="Merge conflicts">
                    <GitCompareArrowsIcon aria-label="Merge conflicts" className="size-3.5 shrink-0 text-red-600 dark:text-red-400" />
                  </Tip>
                )}
                <span className="shrink-0 pl-2 text-xs text-muted-foreground tabular-nums">#{pr.number}</span>
              </a>
              {pr.ship?.status === 'watching' &&
                pr.ship.stages.map((stage, i) => {
                  const look = STAGE_ICON[stage.state]
                  return (
                    <a
                      key={i}
                      href={stage.url}
                      target="_blank"
                      rel="noreferrer"
                      data-stage={stage.state}
                      className="flex h-6 min-w-0 items-center gap-2 rounded-[4px] pr-2 pl-[30px] text-xs text-muted-foreground outline-none hover:bg-foreground/[0.05] hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
                    >
                      <look.icon aria-label={look.label} className={`size-3 shrink-0 ${look.className}`} />
                      <span className="min-w-0 truncate">{stage.name}</span>
                    </a>
                  )
                })}
              {pr.ship?.status === 'watching' && !pr.ship.stages.length && (
                <p className="flex h-6 min-w-0 items-center gap-2 pr-2 pl-[30px] text-xs text-muted-foreground">
                  <LoaderCircleIcon aria-hidden className="size-3 shrink-0 animate-spin motion-reduce:animate-none" />
                  Waiting for checks to start
                </p>
              )}
            </li>
          ))}
        </ul>
      </HoverCardContent>
    </HoverCard>
  )
}
