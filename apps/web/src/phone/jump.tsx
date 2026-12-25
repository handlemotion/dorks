import { useEffect, useEffectEvent, useRef, type RefObject } from 'react'
import { useMessageScroller } from '@dorks/ui/message-scroller'
import { usePhoneThread } from './context'
import { postToHost } from './transport'

const events = new EventTarget()

/** The app's scroll-to-end button was tapped. */
export function receiveScrollToEnd(session: string) {
  events.dispatchEvent(new CustomEvent('end', { detail: session }))
}

/**
 * The chat transcript's side of the app's native scroll-to-end button (it floats over the native composer, in glass). It tells the app
 * when the transcript is more than a screen from its end (and back within half a screen, so it does not flicker at the edge), and
 * takes the button's tap. A jump from far away lands a screen short at once, then glides the rest, so it never streams the whole
 * history past. The transcript's own button stays hidden (`data-native-jump`, styles.css). Nothing here scrolls by itself.
 */
export function PhoneJump({ dorkId, viewport }: { dorkId: string; viewport: RefObject<HTMLElement | null> }) {
  const phone = usePhoneThread()
  const { scrollToEnd } = useMessageScroller()
  const away = useRef(false)
  useEffect(() => {
    if (!phone) return
    let cleanup: (() => void) | undefined
    let retry = 0
    const attach = () => {
      const el = viewport.current
      if (!el) {
        retry = requestAnimationFrame(attach)
        return
      }
      if (el.closest('[data-details-panel]')) return
      const root = el.parentElement
      root?.setAttribute('data-native-jump', '')
      let frame = 0
      const check = () => {
        frame = 0
        const distance = el.scrollHeight - el.scrollTop - el.clientHeight
        const next = away.current ? distance > 80 : distance > 180
        if (next === away.current) return
        away.current = next
        postToHost({ kind: 'scroll', session: dorkId, away: next })
      }
      const onScroll = () => {
        if (!frame) frame = requestAnimationFrame(check)
      }
      el.addEventListener('scroll', onScroll, { passive: true })
      check()
      cleanup = () => {
        el.removeEventListener('scroll', onScroll)
        cancelAnimationFrame(frame)
        root?.removeAttribute('data-native-jump')
        if (away.current) postToHost({ kind: 'scroll', session: dorkId, away: false })
        away.current = false
      }
    }
    attach()
    return () => {
      cancelAnimationFrame(retry)
      cleanup?.()
    }
  }, [phone, dorkId, viewport])
  const jump = useEffectEvent((session: string) => {
    const el = viewport.current
    if (!phone || session !== dorkId || !el || el.closest('[data-details-panel]')) return
    const end = el.scrollHeight - el.clientHeight
    if (end - el.scrollTop > el.clientHeight * 1.5) el.scrollTop = end - el.clientHeight
    scrollToEnd({ behavior: 'smooth' })
  })
  useEffect(() => {
    const listener = (event: Event) => jump((event as CustomEvent<string>).detail)
    events.addEventListener('end', listener)
    return () => events.removeEventListener('end', listener)
  }, [])
  return null
}
