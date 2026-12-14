import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { CopyIcon, FoldVerticalIcon, ReplyIcon, TextSelectIcon, ThumbsDownIcon, ThumbsUpIcon, UnfoldVerticalIcon } from 'lucide-react'
import { postToHost } from '../../phone/transport'
import { DeliveryIcon, type Delivery } from './Delivery'

/**
 * A message's actions in the iPhone app, as Messages has them: a long press (or the hidden Message actions button, for VoiceOver and a
 * keyboard) blurs and dims the thread, lifts the message into focus with Good / Bad response in a tapback capsule over it (a final
 * answer), and opens UIKit's context menu beside it: Copy, Select Text, Reply and the answer's short/full switch, with the message's
 * time in its footer. The app plays the haptic and fades its own chrome (`messageMenu`). A tap outside, a drag or Escape puts it
 * away. The desktop keeps the hover toolbar (HoverActions).
 *
 * The message itself lives in the web view, so the lifted copy is drawn here, not by a native context menu: a clone of the message's
 * DOM (the real one hides under it). As UIKit lays out a context menu, the copy stays where the message was when the menu fits below
 * it (or above it, near the bottom of the screen), else the stack moves until it fits; a message too tall shrinks to fit, down to a
 * size still easy to read, and scrolls past that.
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
/** UIKit's context menu: 250pt wide, 44pt rows of 17pt text led by their symbol (iOS 26), a 13pt header or footer. */
const MENU_WIDTH = 250
/** Messages' tapback platter above the message: a capsule of round reaction buttons. */
const TAPBACK_HEIGHT = 48
/** The least the lifted message shrinks to fit beside its menu: past this its text gets too small to read, and it scrolls instead. */
const MIN_SCALE = 0.7
/** The app's floating bar row under the status bar (apps/mobile FloatingBar's BAR_ROW): it fades while the menu is open, so its room is free. */
const BAR_ROW = 56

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
export function MessageFocus({ children, className, sentAt, delivery, ...actions }: Actions & { children: ReactNode; className?: string; sentAt?: Date; delivery?: Delivery }) {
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
          delivery={delivery}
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

type Box = { left: number; top: number; width: number; height: number; right: number }

/**
 * Where the focus puts the lifted message and its menu, as UIKit lays out a context menu. The room is the screen less the status bar
 * and the home indicator (or the keyboard, when it is up): the app's bar and composer fade while the menu is open. The message shrinks
 * until it fits beside its menu, down to MIN_SCALE, and scrolls past that. The menu goes below the message where it fits there, above
 * where only that fits, and otherwise the whole stack moves until it fits, menu below.
 */
function focusLayout(rect: Box, { menuWidth, menuHeight, tapHeight }: { menuWidth: number; menuHeight: number; tapHeight: number }) {
  const vw = window.innerWidth
  const vh = window.innerHeight
  const lift = px('--phone-lift')
  const top = Math.max(EDGE, px('--phone-top') - BAR_ROW + GAP)
  const bottom = vh - (lift > 0 ? px('--phone-bottom') + lift : Math.max(EDGE, Math.min(px('--phone-bottom'), 42)))
  const end = rect.left + rect.width / 2 > vw / 2

  const room = bottom - top - tapHeight - GAP - menuHeight
  const scale = Math.min(1, Math.max(MIN_SCALE, room / rect.height), (vw - 2 * EDGE) / rect.width)
  const width = rect.width * scale
  const height = Math.min(rect.height * scale, room)
  const scrolls = rect.height * scale > room + 1

  const below = rect.top - tapHeight >= top && rect.top + height + GAP + menuHeight <= bottom
  const above = !below && rect.top - tapHeight - menuHeight - GAP >= top && rect.top + height <= bottom
  const y = below || above ? rect.top : Math.max(top + tapHeight, Math.min(rect.top, bottom - menuHeight - GAP - height))
  const x = end ? rect.right - width : rect.left
  const menuX = Math.max(EDGE, Math.min(end ? x + width - menuWidth : x, vw - EDGE - menuWidth))
  const menuY = above ? y - tapHeight - GAP - menuHeight : y + height + GAP
  return { end, scale, width, height, scrolls, above, x, y, menuX, menuY }
}

/** A message's box at rest: its layout size, centred where it shows now (a press still shrinks it), so the copy wraps its text alike. */
function restingBox(message: HTMLElement, pressed: DOMRect): Box {
  const width = message.offsetWidth
  const height = message.offsetHeight
  const left = pressed.left + (pressed.width - width) / 2
  const top = pressed.top + (pressed.height - height) / 2
  return { left, top, width, height, right: left + width }
}

/** The bubble's corner radius (a transcript answer has none, so 0). */
function bubbleRadius(message: HTMLElement) {
  const bubble = [message.querySelector('[data-slot="bubble-content"]'), message.firstElementChild].find(
    (node): node is Element => !!node && parseFloat(getComputedStyle(node).borderTopLeftRadius) > 0,
  )
  return bubble ? parseFloat(getComputedStyle(bubble).borderTopLeftRadius) : 0
}

function FocusMenu({
  message,
  sentAt,
  delivery,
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
  delivery?: Delivery
  keyboard: boolean
  vote: Vote
  onVote: (vote: Vote) => void
  onSelectText: () => void
  onClosed: (refocus: boolean) => void
}) {
  const dialog = useRef<HTMLDivElement>(null)
  const backdrop = useRef<HTMLDivElement>(null)
  const lifted = useRef<HTMLDivElement>(null)
  const tapback = useRef<HTMLDivElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  // Where the lifted copy came from, as a transform from its place in the focus back to the message's place in the thread.
  const from = useRef('none')
  const closing = useRef(false)
  // A press that starts on the backdrop: its release (or its drag) dismisses. The release of the long press that opened the menu does not.
  const press = useRef<{ x: number; y: number } | undefined>(undefined)
  const [fade, setFade] = useState(false)

  useLayoutEffect(() => {
    const preview = lifted.current
    const list = menu.current
    const shade = backdrop.current
    const reactions = tapback.current
    if (!preview || !list || !shade) return
    const pressed = message.getBoundingClientRect()
    const rect = restingBox(message, pressed)
    const clone = message.cloneNode(true) as HTMLElement
    clone.querySelector('[data-focus-trigger]')?.remove()
    clone.removeAttribute('data-pressing')
    clone.removeAttribute('data-testid')
    clone.querySelectorAll('[id]').forEach((node) => node.removeAttribute('id'))
    // The copy lives outside the thread, so it takes the type the message inherits there (the thread's message size), or it would wrap
    // differently and no longer match.
    const inherited = getComputedStyle(message)
    for (const name of ['font-family', 'font-size', 'line-height', 'letter-spacing', 'color', 'font-weight'] as const) clone.style.setProperty(name, inherited.getPropertyValue(name))

    // The room the focus has: the app's bar and composer fade while it is open, so only the status bar and the home indicator (or the
    // keyboard, when it is up) are kept clear.
    const vw = window.innerWidth
    const menuWidth = Math.min(MENU_WIDTH, vw - 2 * EDGE)
    list.style.width = `${menuWidth}px`
    const { end, scale, width, height, scrolls, above, x, y, menuX, menuY } = focusLayout(rect, {
      menuWidth,
      menuHeight: list.offsetHeight,
      tapHeight: reactions ? TAPBACK_HEIGHT + GAP : 0,
    })

    // The bubble's own corners, scaled, so the clipping scroller follows them.
    const radius = bubbleRadius(message) * scale
    Object.assign(clone.style, {
      width: `${rect.width}px`,
      maxWidth: 'none',
      margin: '0',
      transform: scale < 1 ? `scale(${scale})` : 'none',
      transformOrigin: 'top left',
      transition: 'none',
      pointerEvents: 'none',
    })
    // The scaled copy takes its scaled size in the scroller (a transform alone keeps the layout size).
    const sizer = document.createElement('div')
    Object.assign(sizer.style, { width: `${width}px`, height: `${rect.height * scale}px`, overflow: 'hidden' })
    sizer.append(clone)
    preview.replaceChildren(sizer)
    preview.scrollTop = 0
    setFade(scrolls)
    Object.assign(preview.style, { left: `${x}px`, top: `${y}px`, width: `${width}px`, height: `${height}px`, borderRadius: `${radius}px` })
    Object.assign(list.style, { left: `${menuX}px`, top: `${menuY}px`, transformOrigin: `${above ? 'bottom' : 'top'} ${end ? 'right' : 'left'}` })
    if (reactions) {
      const tapWidth = reactions.offsetWidth
      const tapX = Math.max(EDGE, Math.min(end ? x + width - tapWidth : x, vw - EDGE - tapWidth))
      Object.assign(reactions.style, { left: `${tapX}px`, top: `${y - GAP - TAPBACK_HEIGHT}px`, transformOrigin: `bottom ${end ? 'right' : 'left'}` })
    }
    from.current = `translate(${rect.left - x}px, ${rect.top - y}px) scale(${1 / scale})`
    const fromPressed = `translate(${pressed.left - x}px, ${pressed.top - y}px) scale(${pressed.width / width})`
    message.style.visibility = 'hidden'

    postToHost({ kind: 'messageMenu', open: true })
    if (keyboard) dialog.current?.querySelector<HTMLElement>('[role^="menuitem"]')?.focus({ preventScroll: true })
    else list.focus({ preventScroll: true })

    const opacity = { duration: 180, easing: 'ease-out', fill: 'both' as const }
    shade.animate({ opacity: [0, 1] }, { duration: 240, easing: 'ease-out', fill: 'both' })
    if (reducedMotion()) {
      list.animate({ opacity: [0, 1] }, opacity)
      reactions?.animate({ opacity: [0, 1] }, opacity)
    } else {
      preview.animate({ transform: [fromPressed, 'none'] }, { ...LIFT, fill: 'both' })
      list.animate({ transform: ['scale(0.35)', 'none'] }, { ...LIFT, fill: 'both' })
      list.animate({ opacity: [0, 1] }, opacity)
      reactions?.animate({ transform: ['scale(0.5)', 'none'] }, { ...LIFT, delay: 40, fill: 'both' })
      reactions?.animate({ opacity: [0, 1] }, { ...opacity, delay: 40 })
    }
    return () => {
      message.style.visibility = ''
    }
  }, [message, keyboard])

  const close = (then?: () => void) => {
    if (closing.current) return
    closing.current = true
    const refocus = !!dialog.current?.contains(document.activeElement)
    postToHost({ kind: 'messageMenu', open: false })
    // The thread takes touches again at once; the overlay only finishes drawing its way out.
    if (dialog.current) dialog.current.style.pointerEvents = 'none'
    const reduce = reducedMotion()
    const away = reduce ? { opacity: [1, 0] } : { opacity: [1, 0], transform: ['none', 'scale(0.8)'] }
    const done = Promise.all([
      backdrop.current?.animate({ opacity: [1, 0] }, { duration: 220, easing: 'ease-in', fill: 'both' }).finished,
      menu.current?.animate(away, { duration: 150, easing: 'ease-in', fill: 'both' }).finished,
      tapback.current?.animate(away, { duration: 150, easing: 'ease-in', fill: 'both' }).finished,
      reduce ? undefined : lifted.current?.animate({ transform: ['none', from.current] }, { ...SETTLE, fill: 'both' }).finished,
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

  // The reactions and the menu's rows are one list for the keyboard, in the order they show.
  const items = () => [...(dialog.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? [])]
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
        className="absolute inset-0 touch-none bg-black/10 backdrop-blur-[20px] backdrop-saturate-[1.8] dark:bg-black/40"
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
      {/* The lifted copy: the reader can scroll one too long to fit, its last lines fading under the edge until they come into view. */}
      <div
        ref={lifted}
        aria-hidden
        data-lifted=""
        className={cn(
          'absolute overflow-x-hidden overflow-y-auto overscroll-contain [scrollbar-width:none] motion-safe:will-change-transform',
          fade && '[mask-image:linear-gradient(to_bottom,black_calc(100%-32px),transparent)]',
        )}
        onScroll={(event) => {
          const el = event.currentTarget
          setFade(el.scrollTop + el.clientHeight < el.scrollHeight - 2)
        }}
      />
      {rate && (
        <div ref={tapback} role="group" aria-label="Rate response" data-tapback="" className={cn('absolute flex items-center gap-1 rounded-full p-1', GLASS)}>
          <Reaction label="Good response" on={vote === 'up'} onSelect={() => close(() => choose('up'))}>
            <ThumbsUpIcon aria-hidden className="size-5" strokeWidth={1.75} />
          </Reaction>
          <Reaction label="Bad response" on={vote === 'down'} onSelect={() => close(() => choose('down'))}>
            <ThumbsDownIcon aria-hidden className="size-5" strokeWidth={1.75} />
          </Reaction>
        </div>
      )}
      <div ref={menu} role="menu" tabIndex={-1} aria-label="Message actions" className={cn('absolute overflow-hidden rounded-[22px] outline-none', GLASS, SYSTEM_TEXT)}>
        <MenuItem label="Copy" icon={<CopyIcon aria-hidden className={SYMBOL} strokeWidth={1.6} />} onSelect={() => close(copy)} />
        <MenuItem label="Select Text" icon={<TextSelectIcon aria-hidden className={SYMBOL} strokeWidth={1.6} />} onSelect={() => close(onSelectText)} />
        {onReply && <MenuItem label="Reply" icon={<ReplyIcon aria-hidden className={SYMBOL} strokeWidth={1.6} />} onSelect={() => close(onReply)} />}
        {length && (
          <MenuItem
            label={length.full ? 'Show Short Answer' : 'Show Full Answer'}
            icon={length.full ? <FoldVerticalIcon aria-hidden className={SYMBOL} strokeWidth={1.6} /> : <UnfoldVerticalIcon aria-hidden className={SYMBOL} strokeWidth={1.6} />}
            onSelect={() => close(length.onToggle)}
          />
        )}
        {sentAt && (
          <div className="flex items-center gap-1 border-t-8 border-black/[0.08] px-4 pt-2 pb-2.5 text-[13px] leading-[18px] tracking-[-0.08px] text-[rgb(60_60_67/0.6)] tabular-nums dark:border-black/30 dark:text-[rgb(235_235_245/0.6)]">
            <time dateTime={sentAt.toISOString()}>{TIME.format(sentAt)}</time>
            {delivery && <DeliveryIcon delivery={delivery} className="inline-flex shrink-0" />}
          </div>
        )}
      </div>
    </div>,
    document.body,
  )
}

/** iOS's context menu material: a thin, bright glass over the already blurred thread, with a hairline edge. */
const GLASS =
  'border-[0.5px] border-black/[0.04] bg-[rgb(250_250_250/0.78)] text-[rgb(0_0_0)] backdrop-blur-[30px] backdrop-saturate-[1.8] dark:border-white/[0.08] dark:bg-[rgb(37_37_39/0.78)] dark:text-white'
/** The system font (SF Pro in the app's web view) at the body size, as UIKit's menus set their rows. */
const SYSTEM_TEXT = 'font-[-apple-system,BlinkMacSystemFont,system-ui,sans-serif] text-[17px] leading-[22px] tracking-[-0.43px]'
/** A row's symbol: about the size SF Symbols draw beside 17pt text. */
const SYMBOL = 'size-[18px]'

const PRESSABLE =
  'flex cursor-default items-center outline-none select-none [-webkit-tap-highlight-color:transparent] active:bg-black/[0.08] focus-visible:bg-black/[0.08] dark:active:bg-white/[0.1] dark:focus-visible:bg-white/[0.1]'
const ROW = cn(PRESSABLE, 'w-full')

function MenuItem({ label, icon, onSelect }: { label: string; icon: ReactNode; onSelect: () => void }) {
  return (
    <button
      type="button"
      role="menuitem"
      tabIndex={-1}
      className={cn(ROW, 'h-11 justify-start gap-3 border-b-[0.5px] border-[rgb(60_60_67/0.29)] pr-4 pl-4 text-left last:border-b-0 dark:border-[rgb(84_84_88/0.65)] [&:has(+div)]:border-b-0')}
      onClick={onSelect}
    >
      {/* iOS 26 menus lead each row with its symbol, as the owner's reference shows. */}
      <span className="flex size-5 shrink-0 items-center justify-center">{icon}</span>
      <span className="truncate">{label}</span>
    </button>
  )
}

/** A round reaction in the tapback platter; a chosen one is filled, as Messages marks the tapback you left. */
function Reaction({ label, on, onSelect, children }: { label: string; on: boolean; onSelect: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      role="menuitemcheckbox"
      tabIndex={-1}
      aria-checked={on}
      aria-label={label}
      className={cn(
        PRESSABLE,
        'size-10 shrink-0 justify-center rounded-full',
        on ? 'bg-[rgb(0_122_255)] text-white active:bg-[rgb(0_122_255)] dark:bg-[rgb(10_132_255)]' : 'text-[rgb(0_0_0/0.8)] dark:text-white/90',
      )}
      onClick={onSelect}
    >
      {children}
    </button>
  )
}
