import { useEffect, useState, type RefObject } from 'react'
import { toast } from 'sonner'
import type { ThreadRequest, ThreadResponse } from '../../../mobile/src/lib/threadProtocol'

type DictationResponse = Extract<ThreadResponse, { kind: 'dictation' }>
type DictationAction = Extract<ThreadRequest, { kind: 'dictation' }>['action']
const events = new EventTarget()

export function receiveDictation(message: DictationResponse) {
  events.dispatchEvent(new CustomEvent('dictation', { detail: message }))
}

function request(action: DictationAction) {
  const channel = window.__DORKS_PHONE__?.channel
  if (channel) window.ReactNativeWebView?.postMessage(JSON.stringify({ kind: 'dictation', action, channel }))
}

export function usePhoneDictation(enabled: boolean, textRef: RefObject<HTMLTextAreaElement | null>, setText: (text: string) => void) {
  const [active, setActive] = useState(false)
  useEffect(() => {
    if (!enabled) return
    const receive = (event: Event) => {
      const { active, text, error } = (event as CustomEvent<DictationResponse>).detail
      if (active !== undefined) setActive(active)
      const draft = textRef.current
      if (text && draft) setText([draft.value.trimEnd(), text].filter(Boolean).join(' '))
      if (error) toast.error(error)
    }
    events.addEventListener('dictation', receive)
    return () => events.removeEventListener('dictation', receive)
  }, [enabled, textRef, setText])
  useEffect(() => {
    if (enabled) return () => request('cancel')
  }, [enabled])
  return { active, toggle: () => request(active ? 'stop' : 'start') }
}
