import { useEffect, useEffectEvent, useRef, useState, type RefObject } from 'react'
import { useDorksClient } from '@dorks/client/react'
import { DorkFace } from '../components/DorkFace'
import type { ThreadAvatarOf } from '../components/ThreadAvatar'
import { usePhoneThread } from './context'
import { postToHost } from './transport'

/** How far the thread travels (after the edge's resistance) before letting go refreshes it. */
const ARM = 72
/** Where the thread rests while it refreshes: room for the face under the bar. */
const HOLD = 56
/** The face's edge, in px. */
const FACE = 28
/** The transcript's own room above its first message (styles.css, "phone chrome": the bar's inset plus 12px). */
const LEAD = 12
/** A refresh shows for at least this long, so a fast one does not flash. */
const MIN_REFRESH_MS = 600
/** UIScrollView's resistance past its edge: the further the pull, the less the thread follows. */
const RESISTANCE = 0.55
/** Into the held position, as iOS settles a sheet; back home on the house ease-out. */
const HOLD_EASE = '320ms cubic-bezier(0.32, 0.72, 0, 1)'
const HOME_EASE = '260ms cubic-bezier(0.23, 1, 0.32, 1)'

const rubber = (pull: number, range: number) => (1 - 1 / ((pull * RESISTANCE) / range + 1)) * range

/**
 * Pull to refresh at the top of the iPhone app's chat. The transcript scrolls in the web view (its own pane), so UIKit's refresh control
 * cannot follow it; this does the same here. At the top, a finger dragging down moves the transcript with growing resistance, and the
 * dork's face shows in the gap, grey, filling with its colours from the bottom as the pull nears the point where letting go refreshes.
 * There the app gives a light tap (`haptic`). Let go past it and the transcript rests a face's height down while the thread reads its
 * newest messages and its row again, the face bobbing; then it goes back home. Let go short of it and it goes straight back.
 *
 * Only the transcript's transform moves, so nothing reflows. The touchmove listener that can hold the page still is attached only while
 * the transcript is at its top, so scrolling anywhere else never waits on it.
 */
export function PhonePull({
  dorkId,
  avatar,
  viewport,
  disabled,
  onRefresh,
}: {
  dorkId: string
  avatar: ThreadAvatarOf
  viewport: RefObject<HTMLElement | null>
  /** Disabled while older messages still exist above the drawn window so dragging down at the top loads history instead of refreshing. */
  disabled?: boolean
  onRefresh: () => Promise<void>
}) {
  const phone = usePhoneThread()
  const client = useDorksClient()
  const face = useRef<HTMLDivElement>(null)
  const fill = useRef<HTMLDivElement>(null)
  const [refreshing, setRefreshing] = useState(false)
  // The newest messages, and the dork's row (its state, its name) with them.
  const reload = useEffectEvent(() => {
    client.dork(dorkId).invalidate()
    return onRefresh()
  })
  useEffect(() => {
    const el = viewport.current
    const content = el?.querySelector<HTMLElement>('[data-slot="message-scroller-content"]')
    const mark = face.current
    const color = fill.current
    // Only the chat's own transcript in the iPhone app, and only when at the true start of history; Chat details' panes keep still.
    if (!phone || disabled || !el || !content || !mark || !color || el.closest('[data-details-panel]')) return
    let touch: { id: number; x: number; y: number; pulling?: boolean } | undefined
    let armed = false
    let busy = false
    let listening = false
    let timer: ReturnType<typeof setTimeout> | undefined

    // `full`: the face stays filled while the thread refreshes, though it rests above the point that armed it.
    const paint = (offset: number, ease?: string, full = false) => {
      const progress = full ? 1 : Math.min(offset / ARM, 1)
      content.style.transition = ease ? `transform ${ease}` : 'none'
      content.style.transform = offset ? `translate3d(0, ${offset}px, 0)` : ''
      mark.style.transition = ease ? `transform ${ease}, opacity ${ease}` : 'none'
      // Centred in the gap between the bar and the first message, growing in as it opens.
      mark.style.transform = `translate3d(0, ${(offset + LEAD - FACE) / 2}px, 0) scale(${0.75 + 0.25 * progress})`
      mark.style.opacity = String(Math.min(Math.max((offset - 12) / 28, 0), 1))
      color.style.transition = ease ? `clip-path ${ease}` : 'none'
      color.style.clipPath = `inset(${(1 - progress) * 100}% 0 0 0)`
    }
    const home = (full = false) => {
      paint(0, HOME_EASE, full)
      clearTimeout(timer)
      timer = setTimeout(() => {
        busy = false
        content.style.transition = ''
      }, 260)
    }
    const refresh = async () => {
      busy = true
      paint(HOLD, HOLD_EASE, true)
      setRefreshing(true)
      await Promise.all([reload().catch(() => {}), new Promise((resolve) => setTimeout(resolve, MIN_REFRESH_MS))])
      setRefreshing(false)
      home(true)
    }

    const ours = (e: TouchEvent) => (touch ? Array.from(e.changedTouches).find((t) => t.identifier === touch!.id) : undefined)
    const start = (e: TouchEvent) => {
      // One finger drives it: a second one, or a touch while it refreshes, is left alone.
      if (touch || busy || e.touches.length !== 1 || el.scrollTop > 0) return
      const t = e.changedTouches[0]
      touch = { id: t.identifier, x: t.clientX, y: t.clientY }
    }
    const move = (e: TouchEvent) => {
      const t = ours(e)
      if (!t || !touch) return
      const dx = t.clientX - touch.x
      const dy = t.clientY - touch.y
      // The first move decides: down (more than sideways) from the very top is a pull; anything else scrolls as usual. WebKit starts
      // its own scroll on the first move it is not stopped from, so the pull holds the page from that move on.
      touch.pulling ??= dy > 0 && dy >= Math.abs(dx) && el.scrollTop <= 0
      if (!touch.pulling) return void (touch = undefined)
      if (e.cancelable) e.preventDefault()
      const offset = rubber(Math.max(dy, 0), el.clientHeight)
      if (offset >= ARM && !armed) postToHost({ kind: 'haptic' })
      armed = offset >= ARM
      paint(offset)
    }
    const end = (e: TouchEvent) => {
      if (!ours(e) || !touch) return
      const pulled = touch.pulling
      touch = undefined
      if (!pulled) return
      if (armed && e.type === 'touchend') void refresh()
      else home()
      armed = false
    }
    // At the top only: a non-passive touchmove makes WebKit wait on this page before it scrolls.
    const listen = () => {
      const want = el.scrollTop <= 0 || !!touch
      if (want === listening) return
      listening = want
      if (want) el.addEventListener('touchmove', move, { passive: false })
      else el.removeEventListener('touchmove', move)
    }
    paint(0)
    listen()
    el.addEventListener('scroll', listen, { passive: true })
    el.addEventListener('touchstart', start, { passive: true })
    el.addEventListener('touchend', end, { passive: true })
    el.addEventListener('touchcancel', end, { passive: true })
    return () => {
      clearTimeout(timer)
      el.removeEventListener('scroll', listen)
      el.removeEventListener('touchstart', start)
      el.removeEventListener('touchmove', move)
      el.removeEventListener('touchend', end)
      el.removeEventListener('touchcancel', end)
      content.style.transition = ''
      content.style.transform = ''
    }
  }, [phone, disabled, viewport])
  if (!phone) return null
  return (
    <div ref={face} data-phone-pull aria-hidden className="pointer-events-none absolute inset-x-0 top-(--phone-top) z-10 flex justify-center opacity-0">
      <div data-phone-pull-face data-refreshing={refreshing || undefined} className="relative" style={{ width: FACE, height: FACE }}>
        {/* Grey until the pull fills it with the dork's colours, from the bottom up. */}
        <div className="opacity-50 grayscale">
          <DorkFace state="awake" seed={avatar.seed} fill={avatar.worker ? 'none' : 'ball'} size={FACE} />
        </div>
        <div ref={fill} className="absolute inset-0">
          <DorkFace state="awake" seed={avatar.seed} fill={avatar.worker ? 'none' : 'ball'} size={FACE} />
        </div>
      </div>
    </div>
  )
}
