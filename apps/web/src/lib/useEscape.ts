import { useEffect, useEffectEvent } from 'react'

export function listenForEscape(target: EventTarget, dismiss: (event: Event) => void, capture = false) {
  const onKey = (event: Event) => {
    if ('key' in event && event.key === 'Escape') dismiss(event)
  }
  target.addEventListener('keydown', onKey, capture)
  return () => target.removeEventListener('keydown', onKey, capture)
}

/** Observe Escape for surfaces that manage dismissal outside a dialog primitive. */
export function useEscape(enabled: boolean, dismiss: (event: Event) => void, { target, capture }: { target?: Document; capture?: boolean } = {}) {
  const onEscape = useEffectEvent(dismiss)
  useEffect(() => {
    if (enabled) return listenForEscape(target ?? window, onEscape, capture)
  }, [enabled, target, capture])
}
