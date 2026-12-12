import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { Link, useNavigate, useRouter } from '@tanstack/react-router'
import { EllipsisIcon, PlusIcon } from 'lucide-react'
import { cn } from '@dorks/ui/cn'
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from '@dorks/ui/context-menu'
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@dorks/ui/dropdown-menu'
import { useSidebar } from '@dorks/ui/sidebar'
import { useStoredOrder } from '../lib/storedOrder'
import { faceSeedOf } from '../lib/faceSeed'
import { RowActions, type Chat, type ChatRoute } from './ChatList'
import { DorkFace } from './DorkFace'
import { DORK_ICON_LABEL, dorkIconState, ATTENTION_COLOR, type DorkIconState } from './DorkIcon'
import { Keys } from './Keys'
import { openNewDork } from './NewDorkDialog'
import { PersonFilledIcon } from './PersonFilledIcon'
import { Tip } from './Tip'

/** Profiles shown in the bar before the rest move into the overflow menu (the personal one counts). */
export const PROFILES_SHOWN = 7

/** How much the ball under the pointer grows, and how far (px) from the pointer its neighbours still grow. */
const MAGNIFY = 1.3
const MAGNIFY_REACH = 64

/** The personal profile's key in the bar: no dork picked. */
export const PERSONAL = ''

const MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)
/** ⌃1 to ⌃9 on a Mac (as Arc's spaces), Alt 1 to Alt 9 elsewhere, where Ctrl and a digit belong to the browser's tabs. */
const SWITCH_MOD = MAC ? 'ctrl' : 'alt'

/** The profile a key press picks: ⌃1–⌃9 on a Mac, Alt 1–9 elsewhere, counting the personal profile as 1. */
export function profileForKey(all: string[], e: Pick<KeyboardEvent, 'code' | 'ctrlKey' | 'altKey' | 'metaKey' | 'shiftKey'>, mac = MAC): string | undefined {
  const mod = mac ? e.ctrlKey && !e.metaKey && !e.altKey : e.altKey && !e.metaKey && !e.ctrlKey
  if (!mod || e.shiftKey || !/^Digit[1-9]$/.test(e.code)) return undefined
  return all[Number(e.code.slice(5)) - 1]
}

/**
 * Which profiles the bar shows and which go into its overflow menu. `order` is every profile, the personal one first. Past
 * `PROFILES_SHOWN`, the first ones stay and the last place goes to the picked one when it would otherwise be hidden.
 */
export function splitProfiles(order: string[], picked: string, max = PROFILES_SHOWN): { shown: string[]; hidden: string[] } {
  if (order.length <= max) return { shown: order, hidden: [] }
  // One place is the overflow button itself.
  const room = max - 1
  const head = order.slice(0, room)
  const shown = head.includes(picked) || !order.includes(picked) ? head : [...head.slice(0, room - 1), picked]
  return { shown, hidden: order.filter((id) => !shown.includes(id)) }
}

/** A dork's status in words, for its label and its ball's badge (amber waiting on the owner, red failed). */
function statusLabel(state: DorkIconState): string | undefined {
  if (state === 'attention' || state === 'asking') return 'needs you'
  if (state === 'error') return 'failed'
  return undefined
}

const stateOf = (chat: Chat) => dorkIconState(chat.state, { working: chat.working, attention: chat.attention, unread: chat.unread })

/**
 * The profiles at the sidebar's foot, as a browser's: the personal one (a filled person) and one per dork (its face in a ball), all
 * one size; the picked one sits on the sidebar's selection fill. A dork's face is its status (amber when it needs you, red when it
 * failed, moving while it works). Hovering one names it, clicking it switches profile (the sidebar lists that dork's workers), right-clicking a dork opens its menu. ←/→ move
 * between them, ⌃1–⌃9 (Alt elsewhere) pick one from anywhere. A + after them starts a new dork; past seven profiles the rest
 * wait in a menu behind `…`.
 */
export function ProfileSwitcher({ dorks, picked, orderKey, to = '/dorks' as ChatRoute, className }: { dorks: Chat[]; picked?: string; orderKey: string; to?: ChatRoute; className?: string }) {
  const [order] = useStoredOrder(
    orderKey,
    dorks.map((d) => d.id),
  )
  const byId = new Map(dorks.map((d) => [d.id, d]))
  const ids = order.filter((id) => byId.has(id))
  const all = [PERSONAL, ...ids]
  const current = picked && byId.has(picked) ? picked : PERSONAL
  const { shown, hidden } = splitProfiles(all, current)
  const { isMobile, setOpenMobile } = useSidebar()
  const navigate = useNavigate()
  const bar = useRef<HTMLDivElement>(null)
  const go = (id: string) => {
    if (isMobile) setOpenMobile(false)
    void navigate(id === PERSONAL ? { to: '/dorks', search: {} } : { to, search: { dork: id } })
  }
  const goRef = useRef(go)
  goRef.current = go
  const allRef = useRef(all)
  allRef.current = all
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const id = profileForKey(allRef.current, e)
      if (id === undefined) return
      e.preventDefault()
      goRef.current(id)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  // A dock's magnification (fine pointers, no reduced motion): the ball under the pointer grows most, its neighbours less, from the
  // bar's baseline. Written straight to each ball's transform, so a pointer move renders nothing in React.
  const magnify = (x: number | null) => {
    if (x !== null && !window.matchMedia('(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)').matches) return
    for (const el of bar.current?.querySelectorAll<HTMLElement>('[data-profile-item]') ?? []) {
      const box = el.getBoundingClientRect()
      const near = x === null ? 0 : Math.max(0, 1 - Math.abs(x - (box.left + box.width / 2)) / MAGNIFY_REACH)
      el.style.transform = near > 0 ? `scale(${1 + (MAGNIFY - 1) * near * near})` : ''
    }
  }
  // ←/→ walk the bar (one tab stop: the picked profile), Home and End jump to its ends.
  const onKeyDown = (e: ReactKeyboardEvent) => {
    const items = [...(bar.current?.querySelectorAll<HTMLElement>('[data-profile-item]') ?? [])]
    const at = items.indexOf(document.activeElement as HTMLElement)
    if (at < 0) return
    const next = e.key === 'ArrowRight' ? at + 1 : e.key === 'ArrowLeft' ? at - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : null
    if (next === null) return
    e.preventDefault()
    items[(next + items.length) % items.length]?.focus()
  }
  const shortcut = (id: string) => {
    const n = all.indexOf(id) + 1
    return n >= 1 && n <= 9 ? <Keys keys={[SWITCH_MOD, String(n)]} className="ms-1 me-0.5" /> : null
  }
  return (
    <div
      ref={bar}
      role="toolbar"
      aria-label="Profiles"
      aria-orientation="horizontal"
      onKeyDown={onKeyDown}
      onPointerMove={(e) => e.pointerType === 'mouse' && magnify(e.clientX)}
      onPointerLeave={() => magnify(null)}
      className={cn('flex min-w-0 items-center justify-center gap-0.5', className)}
    >
      {shown.map((id) =>
        id === PERSONAL ? (
          <Tip
            key="personal"
            side="top"
            label={
              <span className="-ms-1 flex items-center gap-1">
                <PersonFilledIcon className="size-3.5" />
                Personal{shortcut(id)}
              </span>
            }
          >
            <Link to="/dorks" search={{}} activeOptions={{ exact: true, includeSearch: true }} onClick={() => isMobile && setOpenMobile(false)} {...item(current === PERSONAL, 'Personal')}>
              <PersonFilledIcon className={cn('size-3.5', current === PERSONAL ? 'text-foreground' : 'text-muted-foreground')} />
            </Link>
          </Tip>
        ) : (
          <DorkProfile key={id} chat={byId.get(id)!} to={to} active={id === current} shortcut={shortcut(id)} onPick={() => isMobile && setOpenMobile(false)} />
        ),
      )}
      {hidden.length > 0 ? (
        <Overflow profiles={hidden.map((id) => (id === PERSONAL ? null : byId.get(id)!))} onPick={go} />
      ) : (
        <Tip side="top" label="New dork">
          <button
            type="button"
            aria-label="New dork"
            data-profile-item
            tabIndex={-1}
            onClick={() => (isMobile && setOpenMobile(false), openNewDork())}
            className={cn(ITEM, 'text-muted-foreground hover:text-foreground')}
          >
            <PlusIcon aria-hidden className="size-3" />
          </button>
        </Tip>
      )}
    </div>
  )
}

/**
 * One place in the bar: a 24px circle holding a 16px icon, filled on hover and, for the picked profile, with the sidebar's selection;
 * on touch 32×40. Only the picked one is a tab stop.
 */
const ITEM =
  'group/profile relative flex size-6 shrink-0 cursor-pointer origin-bottom items-center justify-center rounded-full outline-none transition-[background-color,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] hover:bg-(--app-sidebar-hover) focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring aria-[current=page]:bg-(--app-sidebar-selection) [@media(pointer:coarse)]:h-10 [@media(pointer:coarse)]:w-8'

function item(active: boolean, label: string) {
  return {
    'data-profile-item': true,
    'aria-label': label,
    'aria-current': active ? ('page' as const) : undefined,
    tabIndex: active ? 0 : -1,
    className: ITEM,
  }
}

/** A 6px mark on a ball's top right, ringed in the sidebar's fill: a dork that needs you (amber) or failed (red). */
function Badge({ color }: { color: string }) {
  return <span aria-hidden className="absolute top-0.5 right-0.5 size-1.5 rounded-full ring-[1.5px] ring-(--app-sidebar-fill)" style={{ backgroundColor: color }} />
}

function DorkProfile({ chat, to, active, shortcut, onPick }: { chat: Chat; to: ChatRoute; active: boolean; shortcut: React.ReactNode; onPick: () => void }) {
  const router = useRouter()
  const state = stateOf(chat)
  const status = statusLabel(state)
  const [at, setAt] = useState<{ x: number; y: number }>()
  const label = `${chat.title}, ${status ?? DORK_ICON_LABEL[state]}`
  const link = () => new URL(router.history.createHref(router.buildLocation({ to, search: { dork: chat.id } }).href), window.location.origin).href
  return (
    <ContextMenu>
      <ContextMenuTrigger render={<div className="flex" />} onContextMenu={(e) => setAt({ x: e.clientX, y: e.clientY })} data-chat-id={chat.id}>
        <Tip
          side="top"
          label={
            <span className="-ms-1 flex items-center gap-1">
              <DorkFace state={state} seed={faceSeedOf(chat)} size={16} />
              <span className="max-w-[32ch] truncate">{chat.title}</span>
              {shortcut}
            </span>
          }
        >
          <Link to={to} search={{ dork: chat.id }} onClick={onPick} data-working={chat.working || undefined} {...item(active, label)}>
            <DorkFace state={state} seed={faceSeedOf(chat)} size={16} />
            {status && <Badge color={status === 'failed' ? 'var(--destructive)' : ATTENTION_COLOR} />}
          </Link>
        </Tip>
      </ContextMenuTrigger>
      <ContextMenuContent className="min-w-56">
        <RowActions id={chat.id} link={link} at={at} active={active} />
      </ContextMenuContent>
    </ContextMenu>
  )
}

/** The profiles past the seventh, in a menu over the bar: each with its face and name, a status dot after it, then New dork. */
function Overflow({ profiles, onPick }: { profiles: (Chat | null)[]; onPick: (id: string) => void }) {
  // Something hidden in the menu needs a look: amber when a dork waits on the owner, else red when one failed.
  const states = profiles.flatMap((c) => (c ? [stateOf(c)] : []))
  const flag = states.some((s) => s === 'attention' || s === 'asking') ? ATTENTION_COLOR : states.includes('error') ? 'var(--destructive)' : undefined
  return (
    <DropdownMenu modal={false}>
      <Tip side="top" label={`${profiles.length} more`}>
        <DropdownMenuTrigger
          aria-label={`${profiles.length} more profiles`}
          data-profile-item
          tabIndex={-1}
          className={cn(ITEM, 'w-6 text-muted-foreground hover:text-foreground aria-expanded:text-foreground')}
        >
          <EllipsisIcon aria-hidden className="size-3.5" />
          {flag && <Badge color={flag} />}
        </DropdownMenuTrigger>
      </Tip>
      <DropdownMenuContent side="top" align="center" sideOffset={6} className="w-60">
        <DropdownMenuGroup aria-label="More profiles">
          {profiles.map((c) =>
            c ? (
              <DropdownMenuItem key={c.id} onClick={() => onPick(c.id)}>
                <DorkFace state={stateOf(c)} seed={faceSeedOf(c)} size={16} />
                <span className="min-w-0 flex-1 truncate">{c.title}</span>
                {statusLabel(stateOf(c)) && <span className="text-xs text-muted-foreground">{statusLabel(stateOf(c)) === 'failed' ? 'Failed' : 'Needs you'}</span>}
              </DropdownMenuItem>
            ) : (
              <DropdownMenuItem key="personal" onClick={() => onPick(PERSONAL)}>
                <PersonFilledIcon />
                Personal
              </DropdownMenuItem>
            ),
          )}
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => openNewDork()}>
          <PlusIcon />
          New dork
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
