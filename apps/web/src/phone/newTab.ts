import { useEffect, useEffectEvent } from 'react'

const events = new EventTarget()

/** The chat's New tab button, pressed on the iPhone app's native top rail. */
export function receiveNewTab() {
  events.dispatchEvent(new Event('newTab'))
}

/** In the iPhone app, New tab sits on the native top rail instead of the thread's scrolling tab row: each press runs `add` while `enabled`. */
export function usePhoneNewTab(enabled: boolean, add: () => void) {
  const onPress = useEffectEvent(add)
  useEffect(() => {
    if (!enabled) return
    const receive = () => onPress()
    events.addEventListener('newTab', receive)
    return () => events.removeEventListener('newTab', receive)
  }, [enabled])
}
