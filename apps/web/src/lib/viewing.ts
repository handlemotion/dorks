import { useEffect } from 'react'
import { useDorksClient } from '@dorks/client/react'
import type { ScreenOf } from './screenKind'

/** How often the open chat says so again; Dorks Cloud forgets it after 45 s (apps/cloud src/runtime/push.ts VIEWING_MS). */
const HEARTBEAT_MS = 20_000

/**
 * While a chat is on screen in a visible, focused window, tell Dorks Cloud every 20 s, so its turns are not pushed to the owner's
 * phone meanwhile (docs/mobile.md, "Notifications"); leaving the chat, hiding or blurring the window says it left. A server without
 * the route (the Mac's own companion) answers an error once and is not asked again in this chat.
 */
export function useViewing(dorkId: string, dork: (ScreenOf & { archived?: boolean }) | null | undefined, phone: boolean) {
  const { actions } = useDorksClient()
  // Any live chat (dork, standalone code/chat worker, or directly-opened worker) can push when a turn finishes; the phone's thread
  // leaves viewing heartbeats to apps/mobile, which knows what is on screen.
  const on = !phone && !!dork && !dork.archived
  useEffect(() => {
    if (!on) return
    let refused = false
    let shown = false
    const say = (viewing: boolean) => {
      if (refused) return
      void actions.viewing(dorkId, viewing).catch(() => (refused = true))
    }
    const check = () => {
      const now = document.visibilityState === 'visible' && document.hasFocus()
      if (now) say(true)
      else if (shown) say(false)
      shown = now
    }
    check()
    const timer = setInterval(() => shown && say(true), HEARTBEAT_MS)
    document.addEventListener('visibilitychange', check)
    window.addEventListener('focus', check)
    window.addEventListener('blur', check)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', check)
      window.removeEventListener('focus', check)
      window.removeEventListener('blur', check)
      if (shown) say(false)
    }
  }, [actions, dorkId, on])
}
