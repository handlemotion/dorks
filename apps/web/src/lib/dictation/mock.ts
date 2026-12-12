// The mock app's dictation (docs/dictation.md): a scripted speaker, with no key, no microphone and no network. It says its lines
// word by word as interim guesses, each line ending as a final, with a pause between them, and reports a level that rises while it
// "speaks". `pnpm dev:mock` and the design demo (`/#/dev/chat?dictate=1`) run on it.
import type { DictationTransport } from './session'

export const MOCK_LINES = ['Add a retry to the bridge reconnect,', 'and write a test that wakes the laptop in the middle of a request.', 'Open the pull request when CI is green.']
const WORD_MS = 140
const PAUSE_MS = 700

export const mockTransport: DictationTransport = {
  async open(_grant, on) {
    let line = 0
    let word = 0
    let speaking = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const started = Date.now()
    const words = () => MOCK_LINES[line]!.split(' ')
    const step = () => {
      if (line >= MOCK_LINES.length) return void (speaking = false)
      speaking = true
      word++
      if (word < words().length) {
        on.interim(words().slice(0, word).join(' '))
        timer = setTimeout(step, WORD_MS)
        return
      }
      on.final(MOCK_LINES[line]!)
      line++
      word = 0
      speaking = false
      timer = setTimeout(step, PAUSE_MS)
    }
    timer = setTimeout(step, WORD_MS)
    return {
      send() {},
      finish() {
        clearTimeout(timer)
        // The line it was in the middle of ends where it stopped.
        if (line < MOCK_LINES.length && word > 0) on.final(words().slice(0, word).join(' '))
        speaking = false
      },
      close: () => clearTimeout(timer),
      // A voice-shaped wobble while speaking, a quiet room between lines.
      level() {
        if (!speaking) return 0.03
        const t = (Date.now() - started) / 1000
        return Math.min(1, 0.3 + 0.3 * Math.abs(Math.sin(t * 9.1)) + 0.3 * Math.abs(Math.sin(t * 23.7 + 1)) * Math.abs(Math.sin(t * 3.3)))
      },
    }
  },
}
