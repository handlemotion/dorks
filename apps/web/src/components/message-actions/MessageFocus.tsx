import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { FoldVerticalIcon, TextSelectIcon, UnfoldVerticalIcon } from 'lucide-react'
import { postToHost } from '../../phone/transport'
import { BadIcon, CopyIcon, GoodIcon, ReplyIcon } from './icons'

/**
 * A message's actions in the iPhone app, as Messages has them: a long press (or the hidden Message actions button, for VoiceOver and a
 * keyboard) blurs and dims the thread, lifts the message into focus and opens a rounded menu under it: Good / Bad response in a top
 * row (a final answer), then Copy, Select Text, Reply and the answer's short/full switch, and the message's time at the bottom. The
 * app plays the haptic and fades its own chrome (`messageMenu`). A tap outside, a drag or Escape puts it away. The desktop keeps the
 * hover toolbar (HoverActions).
 *
 * The message itself lives in the web view, so the lifted copy is drawn here, not by a native context menu: a clone of the message's
 * DOM at its place on screen (the real one hides under it), which springs clear of the menu when the menu would not fit below it.
 */

const cn = (...names: (string | false | null | undefined)[]) => names.filter(Boolean).join(' ')

type Vote = 'up' | 'down' | null

/** How long a finger rests on a message before its menu opens (UIKit's context menu waits about as long). */
const HOLD_MS = 450
/** A finger that moves this far is scrolling, not holding. */
const SLOP = 8
/** Between the lifted message and its menu, and the least room kept from the screen's edges. */
const GAP = 8
const EDGE = 16
const MENU_WIDTH = 250

/** A spring as a CSS `linear()` easing and its duration (mass 1), so WAAPI runs it on the compositor. */
function spring(response: number, damping: number) {
  const k = ((2 * Math.PI) / response) ** 2
  const c = (4 * Math.PI * damping) / response
  const dt = 1 / 240
  let x = 0
  let v = 0
  const samples = [0]
  for (let t = 0; t < 2; t += dt) {
    v += (k * (1 - x) - c * v) * dt
    x += v * dt
    samples.push(x)
    // Past this the motion is under a tenth of a pixel for anything a menu moves: the tail would only hold the overlay up.
    if (Math.abs(1 - x) < 0.004 && Math.abs(v) < 0.05) break
  }
  const step = Math.max(1, Math.floor(samples.length / 48))
  const points = samples.filter((_, i) => i % step === 0)
  points[points.length - 1] = 1
  return { easing: `linear(${points.map((p) => +p.toFixed(4)).join(', ')})`, duration: Math.round(samples.length * dt * 1000) }
}

/** The lift: quick, with a little overshoot, as UIKit's preview springs. The return settles without one. */
const LIFT = spring(0.42, 0.78)
const SETTLE = spring(0.34, 1)

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches

const px = (name: string) => parseFloat(getComputedStyle(document.documentElement).getPropertyValue(name)) || 0

const TIME = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

type Actions = {
  text: string
  rate?: boolean
  onVote?: (vote: Vote) => void
  onReply?: () => void
  length?: { full: boolean; onToggle: () => void }
}

/** HoverActions in the phone thread: the message, held for its focus menu. */
export function MessageFocus({ children, className, sentAt, ...actions }: Actions & { children: ReactNode; className?: string; sentAt?: Date }) {
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState<false | 'touch' | 'keyboard'>(false)
  const [selecting, setSelecting] = useState(false)
  const [vote, setVote] = useState<Vote>(null)
  const hold = useRef<{ timer: number; x: number; y: number } | undefined>(undefined)
  const swallowClick = useRef(false)
  const [pressing, setPressing] = useState(false)

  const cancelHold = () => {
    if (hold.current) window.clearTimeout(hold.current.timer)
    hold.current = undefined
    setPressing(false)
  }
  useEffect(() => cancelHold, [])

  // Select Text: the message is text again until a tap lands outside it or Escape; it starts with all of it selected.
  useEffect(() => {
    const el = root.current
    if (!selecting || !el) return
    const content = el.querySelector('[data-slot="bubble-content"], [data-slot="markdown"]') ?? el
    const range = document.createRange()
    range.selectNodeContents(content)
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && el.contains(event.target)) return
      if (event.target instanceof Element && event.target.closest('[data-selection-reply]')) return
      setSelecting(false)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSelecting(false)
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('keydown', escape)
      const now = window.getSelection()
      if (now?.rangeCount && el.contains(now.getRangeAt(0).commonAncestorContainer)) now.removeAllRanges()
    }
  }, [selecting])

  const show = (how: 'touch' | 'keyboard') => {
    cancelHold()
    setSelecting(false)
    setOpen(how)
  }

  return (
    <div
      ref={root}
      data-testid="hover-actions"
      data-message-focus=""
      data-selecting={selecting || undefined}
      data-pressing={pressing || undefined}
      className={cn('group/msg relative min-w-0 motion-safe:transition-transform motion-safe:duration-300 motion-safe:ease-out motion-safe:data-pressing:scale-[0.97]', className)}
      onPointerDown={(event) => {
        swallowClick.current = false
        if (event.pointerType === 'mouse' || selecting || open || !event.isPrimary) return
        if (event.target instanceof Element && event.target.closest('button, input, textarea, [data-no-message-focus]')) return
        const { clientX: x, clientY: y } = event
        setPressing(true)
        hold.current = {
          x,
          y,
          timer: window.setTimeout(() => {
            swallowClick.current = true
            show('touch')
          }, HOLD_MS),
        }
      }}
      onPointerMove={(event) => {
        const h = hold.current
        if (h && Math.hypot(event.clientX - h.x, event.clientY - h.y) > SLOP) cancelHold()
      }}
      onPointerUp={cancelHold}
      onPointerCancel={cancelHold}
      onPointerLeave={cancelHold}
      // A link under the finger that opened the menu does not open too.
      onClickCapture={(event) => {
        if (!swallowClick.current) return
        swallowClick.current = false
        event.preventDefault()
        event.stopPropagation()
      }}
      onContextMenu={(event) => {
        if (selecting) return
        event.preventDefault()
        if (!open) show('touch')
      }}
      onKeyDown={(event) => {
        if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
          event.preventDefault()
          show('keyboard')
        }
      }}
    >
      {children}
      <button ref={trigger} type="button" data-focus-trigger="" className="sr-only" aria-haspopup="menu" aria-expanded={!!open} onClick={() => show('keyboard')}>
        Message actions
      </button>
      {open && root.current && (
        <FocusMenu
          message={root.current}
          sentAt={sentAt}
          keyboard={open === 'keyboard'}
          vote={vote}
          {...actions}
          onVote={(next) => {
            setVote(next)
            actions.onVote?.(next)
          }}
          onSelectText={() => setSelecting(true)}
          onClosed={(refocus) => {
            setOpen(false)
            if (refocus) trigger.current?.focus({ preventScroll: true })
          }}
        />
      )}
    </div>
  )
}

function FocusMenu({
  message,
  sentAt,
  keyboard,
  text,
  rate,
  vote,
  onVote,
  onReply,
  length,
  onSelectText,
  onClosed,
}: Omit<Actions, 'onVote'> & {
  message: HTMLElement
  sentAt?: Date
  keyboard: boolean
  vote: Vote
  onVote: (vote: Vote) => void
  onSelectText: () => void
  onClosed: (refocus: boolean) => void
}) {
  const dialog = useRef<HTMLDivElement>(null)
  const backdrop = useRef<HTMLDivElement>(null)
  const lifted = useRef<HTMLDivElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const from = useRef({ x: 0, y: 0 })
  const closing = useRef(false)
  // A press that starts on the backdrop: its release (or its drag) dismisses. The release of the long press that opened the menu does not.
  const press = useRef<{ x: number; y: number } | undefined>(undefined)

  useLayoutEffect(() => {
    const preview = lifted.current
    const list = menu.current
    const shade = backdrop.current
    if (!preview || !list || !shade) return
    const rect = message.getBoundingClientRect()
    const clone = message.cloneNode(true) as HTMLElement
    clone.querySelector('[data-focus-trigger]')?.remove()
    clone.removeAttribute('data-pressing')
    clone.removeAttribute('data-testid')
    clone.querySelectorAll('[id]').forEach((node) => node.removeAttribute('id'))
    Object.assign(clone.style, { width: `${rect.width}px`, maxWidth: 'none', margin: '0', transform: 'none', transition: 'none' })
    preview.replaceChildren(clone)

    const vw = window.innerWidth
    const vh = window.innerHeight
    const top = Math.max(px('--phone-top'), EDGE)
    const bottom = Math.max(px('--phone-bottom') + px('--phone-lift'), EDGE)
    const menuWidth = Math.min(MENU_WIDTH, vw - 2 * EDGE)
    list.style.width = `${menuWidth}px`
    const menuHeight = list.offsetHeight
    const height = Math.min(rect.height, Math.max(96, vh - top - bottom - menuHeight - GAP))
    const y = Math.max(top, Math.min(rect.top, vh - bottom - menuHeight - GAP - height))
    const end = rect.left + rect.width / 2 > vw / 2
    const menuX = Math.max(EDGE, Math.min(end ? rect.right - menuWidth : rect.left, vw - EDGE - menuWidth))
    Object.assign(preview.style, { left: `${rect.left}px`, top: `${y}px`, width: `${rect.width}px`, height: `${height}px` })
    Object.assign(list.style, { left: `${menuX}px`, top: `${y + height + GAP}px`, transformOrigin: end ? 'top right' : 'top left' })
    from.current = { x: 0, y: rect.top - y }
    message.style.visibility = 'hidden'

    postToHost({ kind: 'messageMenu', open: true })
    if (keyboard) list.querySelector<HTMLElement>('[role^="menuitem"]')?.focus({ preventScroll: true })
    else list.focus({ preventScroll: true })

    const opacity = { duration: 180, easing: 'ease-out', fill: 'both' as const }
    shade.animate({ opacity: [0, 1] }, { duration: 240, easing: 'ease-out', fill: 'both' })
    if (reducedMotion()) {
      list.animate({ opacity: [0, 1] }, opacity)
    } else {
      preview.animate({ transform: [`translateY(${from.current.y}px) scale(0.97)`, 'none'] }, { ...LIFT, fill: 'both' })
      list.animate({ transform: ['scale(0.35)', 'none'] }, { ...LIFT, fill: 'both' })
      list.animate({ opacity: [0, 1] }, opacity)
    }
    return () => {
      message.style.visibility = ''
    }
  }, [message, keyboard])

  const close = (then?: () => void) => {
    if (closing.current) return
    closing.current = true
    const refocus = !!menu.current?.contains(document.activeElement)
    postToHost({ kind: 'messageMenu', open: false })
    // The thread takes touches again at once; the overlay only finishes drawing its way out.
    if (dialog.current) dialog.current.style.pointerEvents = 'none'
    const reduce = reducedMotion()
    const done = Promise.all([
      backdrop.current?.animate({ opacity: [1, 0] }, { duration: 220, easing: 'ease-in', fill: 'both' }).finished,
      menu.current?.animate(reduce ? { opacity: [1, 0] } : { opacity: [1, 0], transform: ['none', 'scale(0.8)'] }, { duration: 150, easing: 'ease-in', fill: 'both' }).finished,
      reduce ? undefined : lifted.current?.animate({ transform: ['none', `translateY(${from.current.y}px)`] }, { ...SETTLE, fill: 'both' }).finished,
    ])
    then?.()
    void done
      .catch(() => {})
      .then(() => {
        // Shown again before focus goes back to it: a hidden element cannot take focus.
        message.style.visibility = ''
        onClosed(refocus && !then)
      })
  }

  // Escape, a resize (the keyboard, a rotation) or the app going to the background puts it away.
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        close()
      }
    }
    const away = () => close()
    document.addEventListener('keydown', key)
    window.addEventListener('resize', away)
    document.addEventListener('visibilitychange', away)
    return () => {
      document.removeEventListener('keydown', key)
      window.removeEventListener('resize', away)
      document.removeEventListener('visibilitychange', away)
    }
  })
  // Unmounted without closing (the chat changed): the app's chrome comes back.
  useEffect(
    () => () => {
      if (!closing.current) postToHost({ kind: 'messageMenu', open: false })
    },
    [],
  )

  const items = () => [...(menu.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? [])]
  const onMenuKey = (event: ReactKeyboardEvent) => {
    const list = items()
    const at = list.indexOf(document.activeElement as HTMLElement)
    const go = (i: number) => {
      event.preventDefault()
      list[(i + list.length) % list.length]?.focus()
    }
    if (event.key === 'Escape') {
      // Here as well as on the document: the thread's own Escape handlers stop it before it gets there.
      event.preventDefault()
      event.stopPropagation()
      close()
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowRight') go(at + 1)
    else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') go(at < 0 ? -1 : at - 1)
    else if (event.key === 'Home') go(0)
    else if (event.key === 'End') go(-1)
    else if (event.key === 'Tab') go(event.shiftKey ? at - 1 : at + 1)
  }

  const copy = () => {
    void navigator.clipboard?.writeText(text).catch(() => {})
  }
  const choose = (next: 'up' | 'down') => onVote(vote === next ? null : next)

  return createPortal(
    <div ref={dialog} role="dialog" aria-modal="true" aria-label="Message actions" className="fixed inset-0 z-[60]" data-message-menu="" onKeyDown={onMenuKey}>
      <div
        ref={backdrop}
        aria-hidden
        className="absolute inset-0 touch-none bg-black/15 backdrop-blur-[18px] backdrop-saturate-150 dark:bg-black/45"
        onPointerDown={(event) => {
          press.current = { x: event.clientX, y: event.clientY }
        }}
        onPointerMove={(event) => {
          const p = press.current
          if (p && Math.hypot(event.clientX - p.x, event.clientY - p.y) > SLOP) {
            press.current = undefined
            close()
          }
        }}
        onPointerUp={() => {
          if (press.current) close()
          press.current = undefined
        }}
      />
      <div ref={lifted} aria-hidden inert className="absolute overflow-x-hidden overflow-y-auto overscroll-contain rounded-[18px] [scrollbar-width:none] motion-safe:will-change-transform" />
      <div
        ref={menu}
        role="menu"
        tabIndex={-1}
        aria-label="Message actions"
        className="absolute overflow-hidden rounded-[22px] bg-popover/80 text-popover-foreground shadow-[0_12px_40px_-6px_rgb(0_0_0/0.28),0_0_0_0.5px_rgb(0_0_0/0.06)] outline-none backdrop-blur-2xl backdrop-saturate-200 dark:bg-[oklch(0.27_0_0/0.8)] dark:shadow-[0_12px_40px_-6px_rgb(0_0_0/0.6),0_0_0_0.5px_rgb(255_255_255/0.1)]"
      >
        {rate && (
          <div role="group" aria-label="Rate response" className="grid grid-cols-2 border-b border-foreground/10">
            <ReactionItem label="Good response" on={vote === 'up'} tone="text-emerald-600 dark:text-emerald-400" onSelect={() => close(() => choose('up'))}>
              <GoodIcon size={22} className="origin-[50%_82%]" />
            </ReactionItem>
            <ReactionItem label="Bad response" on={vote === 'down'} tone="text-destructive" divider onSelect={() => close(() => choose('down'))}>
              <BadIcon size={22} className="origin-[50%_18%]" />
            </ReactionItem>
          </div>
        )}
        <MenuItem label="Copy" icon={<CopyIcon size={19} />} onSelect={() => close(copy)} />
        <MenuItem label="Select Text" icon={<TextSelectIcon aria-hidden className="size-[19px] stroke-[1.5]" />} onSelect={() => close(onSelectText)} />
        {onReply && <MenuItem label="Reply" icon={<ReplyIcon size={19} />} onSelect={() => close(onReply)} />}
        {length && (
          <MenuItem
            label={length.full ? 'Show Short Answer' : 'Show Full Answer'}
            icon={length.full ? <FoldVerticalIcon aria-hidden className="size-[19px] stroke-[1.5]" /> : <UnfoldVerticalIcon aria-hidden className="size-[19px] stroke-[1.5]" />}
            onSelect={() => close(length.onToggle)}
          />
        )}
        {sentAt && (
          <div className="border-t-[6px] border-foreground/[0.06] px-4 py-2.5 text-[13px] text-muted-foreground tabular-nums dark:border-black/25">
            <time dateTime={sentAt.toISOString()}>{TIME.format(sentAt)}</time>
          </div>
        )}
      </div>
    </div>,
    document.body,
  )
}

const ROW = 'flex w-full cursor-default items-center outline-none select-none [-webkit-tap-highlight-color:transparent] active:bg-foreground/[0.08] focus-visible:bg-foreground/[0.08]'

function MenuItem({ label, icon, onSelect }: { label: string; icon: ReactNode; onSelect: () => void }) {
  return (
    <button
      type="button"
      role="menuitem"
      tabIndex={-1}
      className={cn(ROW, 'h-11 justify-between gap-3 border-b border-foreground/10 px-4 text-left text-[17px] leading-none last:border-b-0 [&+div]:border-t-0')}
      onClick={onSelect}
    >
      <span>{label}</span>
      <span className="flex size-5 items-center justify-center text-foreground">{icon}</span>
    </button>
  )
}

function ReactionItem({ label, on, tone, divider, onSelect, children }: { label: string; on: boolean; tone: string; divider?: boolean; onSelect: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      role="menuitemcheckbox"
      tabIndex={-1}
      aria-checked={on}
      aria-label={label}
      className={cn(ROW, 'h-12 justify-center', divider && 'border-l border-foreground/10', on ? tone : 'text-foreground')}
      onClick={onSelect}
    >
      <span className={cn('flex size-9 items-center justify-center rounded-full', on && 'bg-current/10')}>{children}</span>
    </button>
  )
}
