import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { BROWSER_SPEECH_KEY, browserGrant, browserSpeech, SPEECH_SETTLE_MS, speechTransport, type SpeechRecognizer, type SpeechResults } from './browser'
import { DictationFailed, type DictationEvents } from './session'

/** A SpeechRecognition the test drives: it starts when told to, and says what the test makes it say. */
function fakeRecognizer() {
  const calls: string[] = []
  const rec: SpeechRecognizer = {
    lang: '',
    continuous: false,
    interimResults: false,
    onstart: null,
    onresult: null,
    onerror: null,
    onend: null,
    onspeechstart: null,
    onspeechend: null,
    start: () => void calls.push('start'),
    stop: () => void calls.push('stop'),
    abort: () => void calls.push('abort'),
  }
  const results = (from: number, ...list: [text: string, final: boolean][]): SpeechResults => ({
    resultIndex: from,
    results: [...Array<never>(from), ...list.map(([transcript, isFinal]) => Object.assign([{ transcript }], { isFinal }))] as never,
  })
  return { rec, calls, results }
}

function heard() {
  const log: string[] = []
  const on: DictationEvents = { interim: (t) => void log.push('interim:' + t), final: (t) => void log.push('final:' + t), closed: (why) => void log.push('closed:' + why) }
  return { log, on }
}

const store = new Map<string, string>()
beforeEach(() => {
  vi.useFakeTimers()
  store.clear()
  // The web, not the Mac app (isDesktop reads window.__TAURI__).
  vi.stubGlobal('window', {})
  vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

/** A stream opened on a recognizer that started. */
async function listening(languages: string[] = ['en-US']) {
  const f = fakeRecognizer()
  const h = heard()
  const opening = speechTransport(() => f.rec, { startMs: 8000 }).open(browserGrant(languages), h.on)
  await vi.advanceTimersByTimeAsync(0)
  f.rec.onstart!()
  // A start counts once the recognizer has gone a moment without taking it back.
  await vi.advanceTimersByTimeAsync(SPEECH_SETTLE_MS)
  return { ...f, ...h, stream: await opening }
}

describe("the browser's own speech recognition", () => {
  it('is offered where the browser has one, unless the member turned it off', () => {
    expect(browserSpeech()).toBe(false)
    vi.stubGlobal('webkitSpeechRecognition', class {})
    expect(browserSpeech()).toBe(true)
    store.set(BROWSER_SPEECH_KEY, 'off')
    expect(browserSpeech()).toBe(false)
  })

  it('is left alone in the Mac app, whose webview has the API but is untried, unless the member turns it on', () => {
    vi.stubGlobal('webkitSpeechRecognition', class {})
    vi.stubGlobal('window', { __TAURI__: {} })
    expect(browserSpeech()).toBe(false)
    store.set(BROWSER_SPEECH_KEY, 'on')
    expect(browserSpeech()).toBe(true)
  })

  it('listens continuously, in the first of the languages, with guesses that become finals', async () => {
    const d = await listening(['es-MX', 'en-US'])
    expect(browserGrant(['es-MX', 'en-US']).languages).toEqual(['es-MX'])
    expect([d.rec.lang, d.rec.continuous, d.rec.interimResults, d.calls]).toEqual(['es-MX', true, true, ['start']])
    d.rec.onresult!(d.results(0, ['add a', false]))
    d.rec.onresult!(d.results(0, ['add a retry', false], [' to the bridge', false]))
    d.rec.onresult!(d.results(0, ['Add a retry to the bridge.', true]))
    d.rec.onresult!(d.results(1, ['and a', false]))
    expect(d.log).toEqual(['interim:add a', 'interim:add a retry to the bridge', 'final:Add a retry to the bridge.', 'interim:and a'])
  })

  it('starts again when the browser stops by itself after a pause, until Accept', async () => {
    const d = await listening()
    d.rec.onerror!({ error: 'no-speech' })
    await vi.advanceTimersByTimeAsync(5000)
    d.rec.onend!()
    expect(d.calls).toEqual(['start', 'start'])
    expect(d.log).toEqual([])
    // Accept: the recognizer is asked to stop, hands over the last words and ends, which is the end of the recording.
    d.stream.finish()
    d.rec.onresult!(d.results(0, ['Last words.', true]))
    d.rec.onend!()
    expect(d.calls).toEqual(['start', 'start', 'stop'])
    expect(d.log).toEqual(['final:Last words.', 'closed:lost'])
  })

  it('gives up when the service drops, and when the recognizer keeps ending at once', async () => {
    const a = await listening()
    a.rec.onerror!({ error: 'network' })
    a.rec.onend!()
    expect(a.log).toEqual(['closed:lost'])
    expect(a.calls).toEqual(['start'])

    const b = await listening()
    b.rec.onend!()
    b.rec.onend!()
    expect(b.log).toEqual([])
    b.rec.onend!()
    expect(b.log).toEqual(['closed:lost'])
  })

  it('Cancel lets go of the recognizer and hears nothing more from it', async () => {
    const d = await listening()
    const { onresult } = d.rec
    d.stream.close()
    expect(d.calls).toEqual(['start', 'abort'])
    expect(d.rec.onresult).toBe(null)
    onresult!(d.results(0, ['late', true]))
    expect(d.log).toEqual(['final:late'])
  })

  it('shows the level of a voice only while the recognizer hears one', async () => {
    const d = await listening()
    expect(d.stream.level!()).toBe(0.03)
    d.rec.onspeechstart!()
    expect(d.stream.level!()).toBeGreaterThan(0.25)
    d.rec.onspeechend!()
    await vi.advanceTimersByTimeAsync(700)
    expect(d.stream.level!()).toBe(0.03)
  })

  const refused = async (act: (f: ReturnType<typeof fakeRecognizer>) => void | Promise<void>) => {
    const f = fakeRecognizer()
    const opening = speechTransport(() => f.rec, { startMs: 8000 })
      .open(browserGrant(['en-US']), heard().on)
      .catch((e: unknown) => e)
    await vi.advanceTimersByTimeAsync(0)
    await act(f)
    const e = await opening
    expect(e).toBeInstanceOf(DictationFailed)
    return e as DictationFailed
  }

  it('a blocked microphone says so, and is tried again next time', async () => {
    const e = await refused((f) => f.rec.onerror!({ error: 'not-allowed' }))
    expect(e.problem).toBe('denied')
    expect(e.message).toMatch(/microphone access is blocked/)
    expect(store.get(BROWSER_SPEECH_KEY)).toBeUndefined()
    expect((await refused((f) => f.rec.onerror!({ error: 'audio-capture' }))).problem).toBe('no-microphone')
  })

  it('a browser with the API and no service behind it opens the Connect dialog, from then on straight away', async () => {
    vi.stubGlobal('webkitSpeechRecognition', class {})
    const e = await refused((f) => f.rec.onerror!({ error: 'service-not-allowed' }))
    expect(e.problem).toBe('not-connected')
    expect(e.message).toBe("This browser's speech recognition is not available here. Connect a Google API key to dictate.")
    expect(store.get(BROWSER_SPEECH_KEY)).toBe('off')
    expect(browserSpeech()).toBe(false)
  })

  it('a recognizer that never starts (a webview that has the API in name only) is given up on after a few seconds', async () => {
    const e = await refused(async (f) => {
      await vi.advanceTimersByTimeAsync(7999)
      expect(f.calls).toEqual(['start'])
      await vi.advanceTimersByTimeAsync(1)
      expect(f.calls).toEqual(['start', 'abort'])
    })
    expect(e.problem).toBe('not-connected')
    expect(store.get(BROWSER_SPEECH_KEY)).toBe('off')
  })

  it('a recognizer that starts and takes it back a moment later never counts as listening', async () => {
    // Chrome with no microphone: "start", then the error 40 ms on.
    const none = await refused(async (f) => {
      f.rec.onstart!()
      await vi.advanceTimersByTimeAsync(40)
      f.rec.onerror!({ error: 'audio-capture' })
    })
    expect(none.problem).toBe('no-microphone')
    // A browser whose speech service cannot be reached, and one that just stops: the Connect dialog, and another try next time.
    for (const drop of [(f: ReturnType<typeof fakeRecognizer>) => f.rec.onerror!({ error: 'network' }), (f: ReturnType<typeof fakeRecognizer>) => f.rec.onend!()]) {
      const e = await refused(async (f) => {
        f.rec.onstart!()
        await vi.advanceTimersByTimeAsync(300)
        drop(f)
      })
      expect(e.problem).toBe('not-connected')
      expect(e.message).toMatch(/could not reach its service/)
    }
    expect(store.get(BROWSER_SPEECH_KEY)).toBeUndefined()
  })

  it('a service that cannot be reached opens the Connect dialog this once', async () => {
    const e = await refused((f) => f.rec.onerror!({ error: 'network' }))
    expect(e.problem).toBe('not-connected')
    expect(e.message).toMatch(/could not reach its service/)
    expect(store.get(BROWSER_SPEECH_KEY)).toBeUndefined()
  })
})
