import { useRef, useState, type KeyboardEvent } from 'react'
import { PlusIcon, UserRoundIcon } from 'lucide-react'
import { cn } from '@dorks/ui/cn'
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from '@dorks/ui/context-menu'
import { useSidebar } from '@dorks/ui/sidebar'
import type { SidebarScope } from '../lib/sidebarScope'
import { faceSeedOf } from '../lib/faceSeed'
import { ChatMenuItems, type Chat } from './ChatList'
import { DorkFace } from './DorkFace'
import { dorkIconState } from './DorkIcon'
import { openNewDork } from './NewDorkDialog'
import { Tip } from './Tip'

/**
 * A ball's box: the sidebar's own row, square. It is a `sidebar-row`, so the sidebar's one hover fill springs onto it as it does onto
 * the rows, and the picked ball wears the selected row's raised fill (`aria-checked`, styles.css), as the open chat's row does.
 */
const BALL =
  'sidebar-row relative z-10 flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-(--sidebar-row-radius) text-muted-foreground outline-none hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring aria-checked:text-foreground'

/** A dot on a ball's top right: something under it waits on the owner. */
function NeedsYouDot() {
  return <span aria-hidden className="absolute top-1.5 right-1.5 size-2 rounded-full bg-amber-500 ring-2 ring-(--app-sidebar-fill)" />
}

/**
 * The dork balls (docs/modes.md, "App"): the row at the top of the desktop sidebar that picks what it lists, the way the Nerds strip
 * held the coordinators before dorks were chats. **No dork** comes first (the workers the owner started directly), then each dork's
 * ball with its face, which is also its status, then a dashed ball that starts a new dork. They behave as tabs: one is always picked,
 * arrow keys move between them, and the picked one has the sidebar's selected-row fill. `groups` are the dorks in their order (the
 * primary and pinned dorks, then each of the owner's sections, then the rest), with a hairline between groups. A dork's ball has the
 * row's right-click menu.
 */
export function DorkBalls({
  groups,
  scope,
  onPick,
  needsYou,
  workers,
}: {
  groups: Chat[][]
  scope: SidebarScope
  onPick: (scope: SidebarScope) => void
  /** The scopes with a worker (or the dork itself) waiting on the owner. */
  needsYou: ReadonlySet<SidebarScope>
  /** How many live workers each dork runs, for its ball's name. */
  workers?: ReadonlyMap<string, number>
}) {
  const { isMobile, setOpenMobile } = useSidebar()
  const row = useRef<HTMLDivElement>(null)
  const order: SidebarScope[] = ['none', ...groups.flat().map((c) => c.id)]
  const pick = (next: SidebarScope) => {
    if (isMobile) setOpenMobile(false)
    onPick(next)
  }
  const onKeyDown = (e: KeyboardEvent) => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
    if (!step) return
    e.preventDefault()
    const next = order[(order.indexOf(scope) + step + order.length) % order.length]!
    onPick(next)
    row.current?.querySelector<HTMLElement>(`[data-scope="${CSS.escape(next)}"]`)?.focus()
  }
  const tabIndex = (s: SidebarScope) => (s === scope ? 0 : -1)
  return (
    <div ref={row} role="radiogroup" aria-label="Dorks" onKeyDown={onKeyDown} className="-mx-0.5 flex shrink-0 items-center gap-0.5 overflow-x-auto overscroll-x-contain px-0.5 [scrollbar-width:none]">
      <Tip label="No dork: your own workers">
        <button type="button" role="radio" aria-checked={scope === 'none'} aria-label="No dork" data-scope="none" tabIndex={tabIndex('none')} onClick={() => pick('none')} className={BALL}>
          <span className="flex size-8 items-center justify-center rounded-full border border-dashed border-current/40">
            <UserRoundIcon aria-hidden className="size-4" />
          </span>
          {needsYou.has('none') && <NeedsYouDot />}
        </button>
      </Tip>
      {groups
        .filter((g) => g.length > 0)
        .map((group, i) => (
          <div key={group[0]!.id} className="flex shrink-0 items-center gap-0.5">
            {/* A hairline before every group after No dork's: primary and pins, each section, the rest. */}
            <span aria-hidden className={cn('mx-0.5 h-5 w-px shrink-0 bg-border', i > 0 ? '' : 'opacity-0 -mx-px')} />
            {group.map((chat) => (
              <Ball
                key={chat.id}
                chat={chat}
                running={workers?.get(chat.id) ?? 0}
                picked={scope === chat.id}
                needsYou={needsYou.has(chat.id)}
                tabIndex={tabIndex(chat.id)}
                onPick={() => pick(chat.id)}
              />
            ))}
          </div>
        ))}
      <Tip label="New dork">
        <button
          type="button"
          aria-label="New dork"
          onClick={() => {
            if (isMobile) setOpenMobile(false)
            openNewDork()
          }}
          className={BALL}
        >
          <span className="flex size-8 items-center justify-center rounded-full border border-dashed border-current/35">
            <PlusIcon aria-hidden className="size-3.5" />
          </span>
        </button>
      </Tip>
    </div>
  )
}

/** A dork's ball: its face, and on hover its name and the workers it runs ("Dove · runs 2 workers"). */
function Ball({ chat, running, picked, needsYou, tabIndex, onPick }: { chat: Chat; running: number; picked: boolean; needsYou: boolean; tabIndex: number; onPick: () => void }) {
  const state = dorkIconState(chat.state, { working: chat.working, attention: chat.attention, unread: chat.unread })
  const [at, setAt] = useState<{ x: number; y: number }>()
  return (
    <ContextMenu>
      <Tip label={running ? `${chat.title} · runs ${running} worker${running === 1 ? '' : 's'}` : chat.title}>
        <ContextMenuTrigger
          render={<button type="button" />}
          role="radio"
          aria-checked={picked}
          aria-label={chat.title}
          data-scope={chat.id}
          data-chat-id={chat.id}
          tabIndex={tabIndex}
          onClick={onPick}
          onContextMenu={(e) => setAt({ x: e.clientX, y: e.clientY })}
          className={BALL}
        >
          <DorkFace state={state} seed={faceSeedOf(chat)} size={32} />
          {needsYou && <NeedsYouDot />}
        </ContextMenuTrigger>
      </Tip>
      <ContextMenuContent className="min-w-56">
        <ChatMenuItems chat={chat} active={picked} at={at} sections />
      </ContextMenuContent>
    </ContextMenu>
  )
}
