// Dictation on the browser's own speech recognition (the Web Speech API), for a member with neither a plan that includes dictation
// nor a key of their own (docs/dictation.md). The browser opens the microphone and does the listening itself, through whatever
// service it uses (Chrome and Edge send the audio to their maker's servers; Safari uses Apple's), so no grant comes from Dorks'
// server and no audio passes through this code: the stream below only turns the recognizer's results into the session's events.
import type { DictationGrant } from '@dorks/shared/dictation'
import { isDesktop } from '../desktop'
import { voiceWobble } from './pcm'
import { DictationFailed, type DictationTransport } from './session'

/** The part of a SpeechRecognition this uses (TypeScript's DOM types have none). */
export interface SpeechRecognizer {
  lang: string
  continuous: boolean
  interimResults: boolean
  onstart: (() => void) | null
  onresult: ((e: SpeechResults) => void) | null
  onerror: ((e: { error: string }) => void) | null
  onend: (() => void) | null
  onspeechstart: (() => void) | null
  onspeechend: (() => void) | null
  start(): void
  stop(): void
  abort(): void
}
export type SpeechResults = { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }

/**
 * A member's own switch, in localStorage: "off" never uses the browser's recognition (written here when it proves unusable), and
 * "on" tries it in the Mac app too.
 */
export const BROWSER_SPEECH_KEY = 'dorks.dictation.browser'

const recognizer = (): (new () => SpeechRecognizer) | undefined => {
  const w = globalThis as { SpeechRecognition?: new () => SpeechRecognizer; webkitSpeechRecognition?: new () => SpeechRecognizer }
  return w.SpeechRecognition ?? w.webkitSpeechRecognition
}
const saved = (): string | null => {
  try {
    return globalThis.localStorage?.getItem(BROWSER_SPEECH_KEY) ?? null
  } catch {
    return null
  }
}
const remember = (value: 'off') => {
  try {
    globalThis.localStorage?.setItem(BROWSER_SPEECH_KEY, value)
  } catch {
    // Private browsing: it is tried again next time.
  }
}

/**
 * Whether this browser's own speech recognition can stand in. Chrome, Edge and Safari have one; Firefox does not. The Mac app's
 * webview has the API too, but nobody has seen it hear anything there, so there it is used only when the member turns it on.
 */
export function browserSpeech(): boolean {
  const choice = saved()
  if (choice === 'off' || !recognizer()) return false
  return choice === 'on' || !isDesktop()
}

/** What a recording on the browser's recognition runs on: nothing a server made. It lasts as long as the provider's own session. */
export const browserGrant = (languages: readonly string[], now = Date.now()): DictationGrant => ({
  provider: 'browser',
  model: 'browser',
  token: '',
  startBy: now + 60_000,
  expiresAt: now + 10 * 60_000,
  // The recognizer takes one language: the member's first.
  languages: languages.slice(0, 1),
})

const BLOCKED = "Dorks can't hear you: microphone access is blocked. Allow it for this site in your browser, then try again."
const NO_MICROPHONE = 'No microphone found. Connect one and try again.'
const NOT_HERE = "This browser's speech recognition is not available here. Connect a Google API key to dictate."
const NO_SERVICE = "This browser's speech recognition could not reach its service. Try again, or connect a Google API key to dictate."

/** How long the recognizer has to start once the microphone is allowed... */
export const SPEECH_START_MS = 8000
/** ...and while the browser may still be asking the member for it. */
const SPEECH_PROMPT_MS = 60_000
/**
 * A recognizer says it started before it knows whether it can listen: Chrome reports a missing microphone or an unreachable service
 * a moment later. A start counts once this long has passed without one.
 */
export const SPEECH_SETTLE_MS = 600
/** A recognizer that ends by itself this soon after starting, this many times in a row, is not going to listen. */
const QUICK_MS = 1000
const QUICK_ENDS = 3

/** Whether the browser is (or may be) showing its microphone prompt: then the start is the member's to take time over. */
async function promptPending(): Promise<boolean> {
  try {
    return (await navigator.permissions.query({ name: 'microphone' as PermissionName })).state === 'prompt'
  } catch {
    return false
  }
}

/** The recognizer's refusal to start, as the composer's line. `not-connected` opens the Connect dialog: the key is what is left. */
function startProblem(code: string): DictationFailed {
  if (code === 'not-allowed') return new DictationFailed('denied', BLOCKED)
  if (code === 'audio-capture') return new DictationFailed('no-microphone', NO_MICROPHONE)
  // The service could not be reached, or the recognizer stopped as soon as it started: this time, perhaps not the next.
  if (code === 'network' || code === 'dropped') return new DictationFailed('not-connected', NO_SERVICE)
  // The browser has the API and no service behind it (a policy, a webview, a language it does not do): not worth trying again.
  remember('off')
  return new DictationFailed('not-connected', NOT_HERE)
}

/**
 * One recording on a recognizer `make` hands over. The recognizer stops by itself after a pause in speech, so it is started again
 * until the member accepts or cancels.
 */
export function speechTransport(make: () => SpeechRecognizer, o: { startMs?: number; now?: () => number } = {}): DictationTransport {
  const now = o.now ?? Date.now
  return {
    async open(grant, on) {
      const startMs = o.startMs ?? ((await promptPending()) ? SPEECH_PROMPT_MS : SPEECH_START_MS)
      let rec: SpeechRecognizer
      try {
        rec = make()
      } catch {
        throw startProblem('unsupported')
      }
      let started = false
      let finishing = false
      let closed = false
      let fatal = false
      let speaking = false
      let heardAt = 0
      let startedAt = now()
      let quick = 0
      const opened = now()
      rec.continuous = true
      rec.interimResults = true
      if (grant.languages[0]) rec.lang = grant.languages[0]
      rec.onspeechstart = () => void (speaking = true)
      rec.onspeechend = () => void (speaking = false)
      rec.onresult = (e) => {
        heardAt = now()
        quick = 0
        let guess = ''
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const result = e.results[i]!
          const text = result[0]?.transcript ?? ''
          if (result.isFinal) on.final(text)
          else guess += text
        }
        if (guess.trim()) on.interim(guess)
      }
      const letGo = () => {
        closed = true
        rec.onstart = rec.onresult = rec.onerror = rec.onend = rec.onspeechstart = rec.onspeechend = null
        try {
          rec.abort()
        } catch {
          // Already stopped.
        }
      }
      await new Promise<void>((resolve, reject) => {
        let settled = false
        let settle: ReturnType<typeof setTimeout> | undefined
        const refuse = (code: string) => {
          clearTimeout(timer)
          clearTimeout(settle)
          letGo()
          reject(startProblem(code))
        }
        const timer = setTimeout(() => refuse('timeout'), startMs)
        rec.onstart = () => {
          if (started) return
          started = true
          startedAt = now()
          clearTimeout(timer)
          settle = setTimeout(() => {
            settled = true
            resolve()
          }, SPEECH_SETTLE_MS)
        }
        rec.onerror = (e) => {
          // Silence, or our own stop: the end that follows starts it again. Anything else it will not come back from.
          const passing = e.error === 'no-speech' || e.error === 'aborted'
          if (!settled) return passing && started ? undefined : refuse(e.error)
          if (!passing) fatal = true
        }
        rec.onend = () => {
          if (closed) return
          if (!settled) return refuse(started ? 'dropped' : 'ended')
          speaking = false
          if (finishing || fatal) return on.closed('lost')
          quick = now() - startedAt < QUICK_MS ? quick + 1 : 0
          if (quick >= QUICK_ENDS) return on.closed('lost')
          try {
            startedAt = now()
            rec.start()
          } catch {
            on.closed('lost')
          }
        }
        try {
          rec.start()
        } catch {
          refuse('unsupported')
        }
      })
      return {
        // The browser hears the microphone itself.
        send() {},
        finish() {
          finishing = true
          try {
            rec.stop()
          } catch {
            on.closed('lost')
          }
        },
        close: letGo,
        // No audio comes through here, so the waveform follows what the recognizer says it hears: speech, or a result just now.
        level: () => (speaking || now() - heardAt < 600 ? voiceWobble((now() - opened) / 1000) : 0.03),
      }
    },
  }
}

/** The browser's own recognizer. Only reached when `browserSpeech()` said there is one. */
export const browserTransport: DictationTransport = {
  open: (grant, on) =>
    speechTransport(() => {
      const Recognizer = recognizer()
      if (!Recognizer) throw new Error('no speech recognition')
      return new Recognizer()
    }).open(grant, on),
}
