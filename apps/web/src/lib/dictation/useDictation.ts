// A composer's dictation (docs/dictation.md): the mic starts a recording that writes into the composer's own text, at the caret, and
// ends with Accept (the transcript stays, as ordinary text; nothing is sent) or Cancel (the text is as it was). While it records the
// keyboard is its own: Enter accepts, Escape cancels. ⇧⌘D (Ctrl ⇧ D) starts it in the focused composer, or the page's main one, and
// stops it again. It runs on the workspace's plan (lib/dictation/engine.ts), else on the browser's own
// speech recognition where there is one, and otherwise the mic says what it needs. One recording at a time in the window.
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import type { DictationGrant } from '@dorks/shared/dictation'
import { usePhoneThread } from '../../phone/context'
import { browserGrant, browserSpeech, browserTransport } from './browser'
import { elevenlabsTransport } from './elevenlabs'
import { dictationEngine, NO_ENGINE } from './engine'
import { useDictationHost } from './host'
import { browserMicrophone } from './microphone'
import { startDictation, type DictationControls, type DictationTransport } from './session'

/** The shortcut as `Keys` prints it: ⇧ ⌘ D on a Mac, Ctrl ⇧ D elsewhere. Chrome's "bookmark all tabs" on the web, which the page takes over. */
export const DICTATE_KEYS = ['mod', 'shift', 'D']
const MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)
const isShortcut = (e: KeyboardEvent) => e.code === 'KeyD' && e.shiftKey && !e.altKey && (MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey)

async function transport({ provider }: DictationGrant): Promise<DictationTransport> {
  if (provider === 'browser') return browserTransport
  if (provider === 'elevenlabs') return elevenlabsTransport
  return provider === 'mock' ? (await import('./mock')).mockTransport : (await import('./google')).googleTransport
}

/** The one recording in this window, so a second composer never opens the microphone beside it. */
let recordingIn: object | null = null

const typesElsewhere = (el: Element | null, mine: Element | null) =>
  !!el &&
  el !== mine &&
  el !== document.body &&
  (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement || (el instanceof HTMLElement && el.isContentEditable))

export type DictationPhase = 'idle' | 'starting' | 'listening' | 'finishing'
export type Dictation = ReturnType<typeof useDictation>

export function useDictation({
  text,
  setText,
  textRef,
  disabled,
  main,
}: {
  text: string
  setText: (text: string) => void
  textRef: RefObject<HTMLTextAreaElement | null>
  /** The composer takes no text now (sending, or closed). */
  disabled?: boolean
  /** The page's main composer: the shortcut starts here when no other field has the cursor. */
  main?: boolean
}) {
  const host = useDictationHost()
  const phone = usePhoneThread()
  const [phase, setPhase] = useState<DictationPhase>('idle')
  const [notice, setNotice] = useState<string>()
  const controls = useRef<DictationControls | undefined>(undefined)
  const self = useRef({})
  const latest = useRef({ text, setText, host, disabled, main })
  latest.current = { text, setText, host, disabled, main }
  // The iPhone app has its own composer and keyboard dictation.
  const offered = !!host && !phone

  const start = useCallback(() => {
    const { host, text, disabled } = latest.current
    if (!host || controls.current || recordingIn || disabled) return
    const engine = dictationEngine(host.settings, browserSpeech())
    if (engine === 'none') return setNotice(NO_ENGINE)
    // The browser's own recognition opens the microphone itself, and its grant is made here: no server is asked.
    const browser = engine === 'browser'
    const languages = () => (navigator.languages?.length ? navigator.languages : [navigator.language])
    setNotice(undefined)
    const el = textRef.current
    const focused = !!el && document.activeElement === el
    const from = focused ? el.selectionStart : text.length
    const to = focused ? el.selectionEnd : text.length
    recordingIn = self.current
    setPhase('starting')
    controls.current = startDictation({
      before: text.slice(0, from),
      after: text.slice(to),
      // The mock app's script speaks for itself: no microphone is opened, and no permission asked.
      microphone: browser || host.settings.provider === 'mock' ? null : browserMicrophone(),
      grant: browser ? async () => browserGrant(languages()) : () => host.grant(languages()),
      transport,
      onText: (next) => {
        latest.current.setText(next)
        // A long prompt scrolls: the words being said stay in view when they go at its end.
        if (to === text.length) requestAnimationFrame(() => textRef.current?.scrollTo({ top: textRef.current.scrollHeight }))
      },
      onListening: () => setPhase((p) => (p === 'starting' ? 'listening' : p)),
      // A recording on the plan (Dorks' key) tells the server how long it listened, for its one log line. One whose stream never
      // opened sent no audio, so there is nothing to tell.
      onGrantEnd: (grant, seconds) => {
        if (grant.via === 'plan' && seconds > 0) host.end?.(seconds)
      },
      onEnd: (outcome) => {
        controls.current = undefined
        if (recordingIn === self.current) recordingIn = null
        setPhase('idle')
        if (outcome.kind === 'failed') setNotice(outcome.message)
        else if (outcome.kind === 'accepted' && outcome.notice) setNotice(outcome.notice)
        // The cursor goes back in the box, after what was said, once the text has rendered.
        const caret = outcome.kind === 'accepted' ? outcome.caret : from
        requestAnimationFrame(() => {
          const box = textRef.current
          if (!box || latest.current.disabled) return
          box.focus()
          box.setSelectionRange(caret, caret)
        })
      },
    })
  }, [textRef])

  const accept = useCallback(() => {
    if (!controls.current) return
    setPhase('finishing')
    controls.current.accept()
  }, [])
  const cancel = useCallback(() => controls.current?.cancel(), [])
  const level = useCallback(() => controls.current?.level() ?? 0, [])

  useEffect(() => {
    if (!offered) return
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing) return
      if (controls.current) {
        const act = e.key === 'Escape' ? cancel : e.key === 'Enter' || isShortcut(e) ? accept : undefined
        if (!act) return
        // Before the box sees it: Enter must not send, and Escape must not drop the reply.
        e.preventDefault()
        e.stopImmediatePropagation()
        return act()
      }
      if (!isShortcut(e) || recordingIn) return
      const active = document.activeElement
      const mine = active === textRef.current || (!!latest.current.main && !typesElsewhere(active, textRef.current))
      if (!mine || document.querySelector('[role=dialog][aria-modal=true], [role=alertdialog]')) return
      e.preventDefault()
      start()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [offered, accept, cancel, start, textRef])

  // Leaving the page mid-recording lets go of the microphone and the stream.
  useEffect(() => () => controls.current?.cancel(), [])

  return {
    offered,
    /** What the next recording runs on. */
    engine: host ? dictationEngine(host.settings, browserSpeech()) : 'none',
    phase,
    recording: phase !== 'idle',
    start,
    accept,
    cancel,
    level,
    /** A line to show under the box: why the last recording failed or stopped by itself. */
    notice,
    dismissNotice: useCallback(() => setNotice(undefined), []),
  }
}
