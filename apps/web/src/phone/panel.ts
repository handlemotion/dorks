import { useEffect, useEffectEvent } from 'react'

const events = new EventTarget()

/** Selects a details panel from the iPhone app's native right-panel button menu (`null` returns to the chat transcript). */
export function receiveSelectPanel(key: string | null) {
  events.dispatchEvent(new CustomEvent<string | null>('selectPanel', { detail: key }))
}

/** Listens for panel selection from the iPhone app's native right-panel button menu. */
export function usePhoneSelectPanel(enabled: boolean, onSelect: (key: string | null) => void) {
  const handle = useEffectEvent(onSelect)
  useEffect(() => {
    if (!enabled) return
    const receive = (event: Event) => handle((event as CustomEvent<string | null>).detail)
    events.addEventListener('selectPanel', receive)
    return () => events.removeEventListener('selectPanel', receive)
  }, [enabled])
}
