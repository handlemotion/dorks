import { LOCATION_NAMES, type DorkLocation, type DorkMode, type DorkState, type SessionPr, type SubscriptionView } from '@dorks/shared'
import { Link, useRouter, type RegisteredRouter } from '@tanstack/react-router'
import { move } from '@dnd-kit/helpers'
import { Accessibility, defaultPreset, KeyboardSensor, PointerActivationConstraints, PointerSensor } from '@dnd-kit/dom'
import { DragDropProvider, type DragEndEvent, type DragOverEvent, type DragStartEvent } from '@dnd-kit/react'
import { isSortable, useSortable } from '@dnd-kit/react/sortable'
import { createContext, Fragment, memo, useContext, useEffect, useRef, useState, type ReactNode, type Ref } from 'react'
import { CheckIcon, ChevronDownIcon, ChevronUpIcon, GitCompareArrowsIcon, LoaderCircleIcon } from '@dorks/ui/icons'
import { useDorks } from '@dorks/client/react'
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from '@dorks/ui/context-menu'
import { ChatRowMenuItems } from './ChatActions'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@dorks/ui/hover-card'
import { useStoredOrder } from '../lib/storedOrder'
import { Tip } from './Tip'
import { DORK_ICON_LABEL, dorkIconState, type DorkIconState } from './DorkIcon'
import { DorkFace, WorkerFace } from './DorkFace'
import { faceSeedOf } from '../lib/faceSeed'
import { isDork } from '../lib/screenKind'
import { LOCATION_ICONS } from './LocationMenu'
import { SIDEBAR_ROW } from './sidebarChrome'
import { PrIcon, prStatus } from './PrStatus'
import { STAGE_ICON } from './ShipCard'
import { PersonAvatar, useTeamView } from './Teammates'
import type { Person } from '@dorks/client'
import { ShimmerTitle } from './ShimmerTitle'

export type PrState = SubscriptionView['state']

/** One of a chat's pull requests in the sidebar; `state` is absent until the server has looked at it. */
export type ChatPr = Omit<SessionPr, 'repo' | 'url' | 'state'> & { url?: string; state?: PrState }

/** What the sidebar shows of a chat (a dork). */
export type Chat = {
  /** Dork id, passed through as the `dork` search param of the chat route. */
  id: string
  title: string
  /** `owner/name`; the sidebar groups workers by it. */
  repo?: string
  buildId?: string | null
  /** Its build's name, for the row's tooltip. */
  buildName?: string
  /** Where it runs: a worker's row shows its mark at the right edge. Absent: no mark. */
  location?: DorkLocation
  /** Something is moving in this chat. */
  working: boolean
  /** Lifecycle state of the dork, used to distinguish working (animated grey), unread (blue), awake (still grey) and asleep (grey outline). */
  state?: DorkState
  /** True when the dork is waiting on the owner (computer access, build approval, etc.). */
  attention?: boolean
  /** Why it is in `error`, in plain words: the row's tooltip and its label say it. */
  error?: string
  /** The agent finished a turn the owner has not opened yet: the icon is blue. */
  unread?: boolean
  /** The chat's pull requests, oldest first. */
  prs?: ChatPr[]
  /** A dork (coordinator) shows its emoji instead of the working icon (docs/crew.md). */
  icon?: string
  /** The seed a dork's face is drawn from (the one New dork showed); absent: its id. */
  faceSeed?: string
  mode?: DorkMode
  /** A worker's coordinator: workers live inside their dork, not in the sidebar. */
  parentId?: string | null
  /** The teammate who started it, on a team server (docs/cloud.md). */
  createdBy?: Person
  /** In a team org: the teammates added to it (docs/cloud.md). */
  people?: Person[]
  /** Its last activity (epoch ms): the sidebar's Done group lists newest first. */
  lastActivityAt?: number
  /** Archived: listed only in the sidebar's Done group. */
  archived?: boolean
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
  renderAfter,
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
  /** Extra content rendered directly under a row (e.g., an orchestrator's child workers). */
  renderAfter?: (chat: Chat) => ReactNode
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
      {shown.map((id) => {
        const chat = byId.get(id)!
        return (
          <Fragment key={id}>
            <ChatItem chat={chat} index={order.indexOf(id)} to={to} active={id === activeId} onArchive={onArchive} />
            {renderAfter?.(chat)}
          </Fragment>
        )
      })}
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
 * Room at the right edge for where a worker runs, or on hover Mark done in its place, and for the PRs (with the conflict mark or the
 * spinner) left of it. A dork's row has no place: only hover takes the edge. Literal, for Tailwind.
 */
function rowPad(hasPrs: boolean, marked: boolean, archivable: boolean, placed: boolean) {
  if (placed) return !hasPrs ? 'pr-8' : marked ? 'pr-[5.5rem]' : 'pr-[4.5rem]'
  if (!hasPrs) return archivable ? 'group-hover/row:pr-8' : ''
  if (marked) return archivable ? 'pr-16 group-hover/row:pr-[5.5rem]' : 'pr-16'
  return archivable ? 'pr-12 group-hover/row:pr-[4.5rem]' : 'pr-12'
}

/** Where the PRs sit: left of the place, or at the edge until hover brings Mark done. */
const prsAt = (archivable: boolean, placed: boolean) => (placed ? 'right-8' : archivable ? 'right-2 group-hover/row:right-8' : 'right-2')

/**
 * A chat row. The leading DorkIcon (flat colours, no gradients) animates in grey while the chat is working (and its title shimmers),
 * is yellow while the dork waits on the owner (moving while its turn still runs), blue while a finished turn is unread, still grey
 * once read and a grey outline when asleep. A worker's right edge shows where it runs (the marks of LocationMenu), which gives way to Mark
 * done on hover. Before it come the chat's pull requests (`PrBadge`) and a spinner while a merge is shipping; hovering them lists the PRs and the checks still running. The row is
 * active (`data-active`, `aria-current`) while its chat is the one in the URL. Hovering the row shows Mark done at its edge (with
 * `onArchive`; the PRs move left of it); a right click opens the chat's menu (ChatActions' ChatRowMenuItems) in the app's own menu.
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

/** Memoized: the sidebar redraws whenever any session changes (in a cloud org, all day long), and a long list must not redraw with it. */
const ChatItem = memo(function ChatItem({ chat, index, to, active, onArchive }: { chat: Chat; index: number; to: ChatRoute; active: boolean; onArchive?: (id: string) => void }) {
  // `data` feeds announcements; the link is the handle so interactive-element filtering allows row drags.
  const { ref, handleRef, isDragging } = useSortable({ id: chat.id, index, data: chat })
  const router = useRouter()
  const prs = chat.prs ?? []
  const shipping = prs.some((p) => p.ship?.status === 'watching')
  const conflict = prs.some((p) => p.state === 'open' && p.conflict)
  const [at, setAt] = useState<{ x: number; y: number }>()
  const placed = !isDork(chat) && !!chat.location
  const pad = rowPad(prs.length > 0, shipping || conflict, !!onArchive, placed)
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
        className={`group/row relative flex min-w-0 data-[dragging]:z-30 data-[dragging]:opacity-60`}
      >
        <ChatLink chat={chat} to={to} active={active} linkRef={handleRef} rowPadding={pad} archivable={!!onArchive} />
        {prs.length > 0 && <PrBadge prs={prs} shipping={shipping} conflict={conflict} className={prsAt(!!onArchive, placed)} onClick={() => void router.navigate({ to, search: { dork: chat.id } })} />}
        {onArchive && (
          <Tip label="Mark done">
            <button type="button" aria-label={`Mark ${chat.title} done`} onClick={() => onArchive(chat.id)} className={`${ROW_BUTTON} right-1`}>
              <CheckIcon aria-hidden className="size-3.5" />
            </button>
          </Tip>
        )}
      </ContextMenuTrigger>
      <ContextMenuContent className="min-w-56">
        <RowActions id={chat.id} link={link} at={at} active={active} />
      </ContextMenuContent>
    </ContextMenu>
  )
})

function ChatLink({ chat, to, active, linkRef, rowPadding, archivable }: { chat: Chat; to: ChatRoute; active: boolean; linkRef: Ref<HTMLAnchorElement>; rowPadding: string; archivable: boolean }) {
  const intent = usePrefetchIntent(chat.id)
  const iconState = dorkIconState(chat.state, { working: chat.working, attention: chat.attention, unread: chat.unread })
  const iconLabel = DORK_ICON_LABEL[iconState]
  const { team, isSelf } = useTeamView()
  // Someone else started it (a teammate, docs/cloud.md): their initials end the title.
  const starter = team && chat.createdBy && !isSelf(chat.createdBy.id) ? chat.createdBy : undefined
  const named = starter ? `${chat.title} · started by ${starter.name}` : chat.title
  // A failed session says why where it is listed, not only once it is opened.
  const title = [named, chat.state === 'error' && chat.error, placeOf(chat)].filter(Boolean).join(' · ')
  const anchor = (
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
      className={`${SIDEBAR_ROW} ${rowPadding}`}
    >
      {chat.icon ? (
        <span aria-hidden className="flex size-3.5 shrink-0 items-center justify-center text-[13px] leading-none">
          {chat.icon}
        </span>
      ) : isDork(chat) ? (
        <WorkerFace state={iconState} id={faceSeedOf(chat)} size={16} linePx={ROW_FACE_LINE_PX} label={iconLabel} inherit className="-mx-px" />
      ) : (
        <DorkFace state={iconState} seed={faceSeedOf(chat)} size={16} label={iconLabel} className="-mx-px" />
      )}
      <RowText id={chat.id} title={chat.title} starter={starter} working={chat.working} />
      <RowPlace chat={chat} archivable={archivable} />
    </Link>
  )
  return anchor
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
/** A worker face's line width in a row, in screen pixels: as thin as the row's icons (about 1px) look
 * beside a face's solid eyes, so the face reads as one of them rather than a heavier mark. */
const ROW_FACE_LINE_PX = 1

/** Where a worker runs, in words: `Ubuntu, web` (the place, then its build), or `Local`. */
const placeOf = (chat: Chat) => !isDork(chat) && chat.location && [LOCATION_NAMES[chat.location], chat.buildName].filter(Boolean).join(', ')

/** Where a worker runs, at its row's right edge; Mark done takes its place on hover (`archivable`). */
function RowPlace({ chat, archivable }: { chat: Chat; archivable: boolean }) {
  const place = placeOf(chat)
  if (!place) return null
  const Icon = LOCATION_ICONS[chat.location!]
  return (
    <span
      role="img"
      aria-label={`Runs on ${place}`}
      data-testid="chat-place"
      className={`absolute top-1/2 right-2 flex -translate-y-1/2 text-muted-foreground ${archivable ? 'group-hover/row:opacity-0 group-has-[button:focus-visible]/row:opacity-0' : ''}`}
    >
      <Icon aria-hidden />
    </span>
  )
}

function RowText({ id, title, starter, working }: { id: string; title: string; starter?: Chat['createdBy']; working: boolean }) {
  return (
    <>
      <ShimmerTitle id={id} text={title} working={working} className="mr-auto min-w-0 truncate" />
      {starter && <PersonAvatar person={starter} size="xs" />}
    </>
  )
}

/** A row's hover button (Mark done): 24px, at the row's right edge, filled only on hover. */
const ROW_BUTTON =
  'absolute top-1/2 z-20 flex size-6 -translate-y-1/2 cursor-pointer items-center justify-center rounded-(--control-radius) text-muted-foreground opacity-0 outline-none group-hover/row:opacity-100 hover:bg-foreground/[0.05] hover:text-foreground focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-ring [@media(hover:none)]:hidden'

/** A row's right-click menu: the chat's actions (ChatActions), read from the sidebar's list once the menu opens. */
export function RowActions({ id, link, at, active }: { id: string; link: () => string; at?: { x: number; y: number }; active: boolean }) {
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
            className={`absolute top-1/2 z-20 flex h-6 -translate-y-1/2 cursor-pointer items-center gap-1.5 text-xs tabular-nums ${className}`}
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
