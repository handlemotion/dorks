import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import type { DictationGrant } from '@dorks/shared/dictation'
import {
  composeDictation,
  DictationFailed,
  EXPIRY_MARGIN_MS,
  LIMIT_NOTICE,
  limitNotice,
  LOST_NOTICE,
  QUIET_MS,
  SETTLE_MS,
  startDictation,
  type DictationEvents,
  type DictationOutcome,
  type DictationStream,
  type Microphone,
} from './session'

const T0 = 1_000_000
const grantAt = (now: number, over: Partial<DictationGrant> = {}): DictationGrant => ({
  provider: 'google',
  model: 'gemini-transcribe-live-1',
  token: 'auth_tokens/t',
  startBy: now + 60_000,
  expiresAt: now + 11 * 60_000,
  languages: [],
  ...over,
})

/** A provider's stream as a fake: the test plays the provider through `on`. */
function fakeProvider() {
  const p = {
    on: undefined as DictationEvents | undefined,
    opened: [] as DictationGrant[],
    sent: [] as Int16Array[],
    finished: 0,
    closed: 0,
    /** Set to make the next `open` fail. */
    refuse: undefined as Error | undefined,
    transport: async () => ({
      async open(grant: DictationGrant, on: DictationEvents): Promise<DictationStream> {
        p.opened.push(grant)
        if (p.refuse) {
          const e = p.refuse
          p.refuse = undefined
          throw e
        }
        p.on = on
        return { send: (pcm) => void p.sent.push(pcm), finish: () => void p.finished++, close: () => void p.closed++ }
      },
    }),
  }
  return p
}

function fakeMicrophone(start: () => Promise<void> = async () => {}) {
  const m = { onAudio: undefined as ((pcm: Int16Array) => void) | undefined, stops: 0 }
  const microphone: Microphone = {
    start: async (onAudio) => {
      m.onAudio = onAudio
      await start()
    },
    level: () => 0.5,
    stop: () => void m.stops++,
  }
  return {
    ...m,
    microphone,
    say: (n: number) => m.onAudio!(new Int16Array([n])),
    get stops() {
      return m.stops
    },
  }
}

/** A dictation in a field that reads `before|after`, with fakes for everything outside it. */
function dictate(o: { before?: string; after?: string; mic?: ReturnType<typeof fakeMicrophone>; grant?: () => Promise<DictationGrant> } = {}) {
  const provider = fakeProvider()
  const mic = o.mic ?? fakeMicrophone()
  const texts: string[] = []
  const state = { outcome: undefined as DictationOutcome | undefined, listening: 0, grants: 0, ended: [] as [token: string, seconds: number][] }
  const controls = startDictation({
    before: o.before ?? '',
    after: o.after ?? '',
    microphone: mic.microphone,
    grant: async () => {
      state.grants++
      return o.grant ? o.grant() : grantAt(Date.now())
    },
    transport: provider.transport,
    onText: (t) => void texts.push(t),
    onListening: () => void state.listening++,
    onGrantEnd: (grant, seconds) => void state.ended.push([grant.token, seconds]),
    onEnd: (outcome) => void (state.outcome = outcome),
  })
  return { provider, mic, texts, state, controls, text: () => texts.at(-1) }
}
const settled = () => vi.advanceTimersByTimeAsync(0)

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(T0)
})
afterEach(() => vi.useRealTimers())

describe('composeDictation', () => {
  it('puts what was said at the caret, with a space where words would touch', () => {
    expect(composeDictation('', ['Hello there.'], '')).toEqual({ text: 'Hello there.', caret: 12 })
    expect(composeDictation('Fix the bug', ['and add a test.'], '')).toEqual({ text: 'Fix the bug and add a test.', caret: 27 })
    expect(composeDictation('Fix ', ['the bug'], 'today')).toEqual({ text: 'Fix the bug today', caret: 11 })
    expect(composeDictation('(', ['see below'], ')')).toEqual({ text: '( see below)', caret: 11 })
  })
  it('leaves the field alone while nothing was said', () => {
    expect(composeDictation('Fix', ['', '  '], ' it')).toEqual({ text: 'Fix it', caret: 3 })
  })
})

describe('a dictation', () => {
  it('shows each guess live, and a final replaces the guess and stays', async () => {
    const d = dictate({ before: 'Note:' })
    await settled()
    expect(d.state.listening).toBe(1)
    d.provider.on!.interim('add a')
    d.provider.on!.interim('add a retry')
    expect(d.texts).toEqual(['Note: add a', 'Note: add a retry'])
    d.provider.on!.final('Add a retry.')
    expect(d.text()).toBe('Note: Add a retry.')
    d.provider.on!.interim('then')
    expect(d.text()).toBe('Note: Add a retry. then')
    d.provider.on!.final('Then ship it.')
    expect(d.text()).toBe('Note: Add a retry. Then ship it.')
    expect(d.state.outcome).toBeUndefined()
  })

  it('a final with no text only clears the guess', async () => {
    const d = dictate()
    await settled()
    d.provider.on!.interim('um')
    d.provider.on!.final('')
    expect(d.text()).toBe('')
  })

  it('accept waits for the final of what was being said, then leaves the transcript and lets go of everything', async () => {
    const d = dictate({ before: 'A', after: 'Z' })
    await settled()
    d.provider.on!.interim('bee')
    d.controls.accept()
    expect(d.mic.stops).toBe(1)
    expect(d.provider.finished).toBe(1)
    expect(d.state.outcome).toBeUndefined()
    d.provider.on!.final('B.')
    await vi.advanceTimersByTimeAsync(QUIET_MS)
    expect(d.state.outcome).toEqual({ kind: 'accepted', text: 'A B. Z', caret: 4 })
    expect(d.provider.closed).toBe(1)
    // A late word from the provider changes nothing once it is over.
    d.provider.on!.interim('late')
    expect(d.text()).toBe('A B. Z')
  })

  it('accept keeps the last guess when its final never comes', async () => {
    const d = dictate()
    await settled()
    d.provider.on!.interim('almost there')
    d.controls.accept()
    await vi.advanceTimersByTimeAsync(SETTLE_MS - 1)
    expect(d.state.outcome).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(d.state.outcome).toEqual({ kind: 'accepted', text: 'almost there', caret: 12 })
  })

  it('accept with nothing in flight ends after a short wait for a late word', async () => {
    const d = dictate()
    await settled()
    d.provider.on!.final('Done.')
    d.controls.accept()
    await vi.advanceTimersByTimeAsync(QUIET_MS)
    expect(d.state.outcome).toMatchObject({ kind: 'accepted', text: 'Done.' })
  })

  it('cancel puts back what was there and lets go of the microphone and the stream', async () => {
    const d = dictate({ before: 'Keep ', after: 'this' })
    await settled()
    d.provider.on!.final('not')
    expect(d.text()).toBe('Keep not this')
    d.controls.cancel()
    expect(d.text()).toBe('Keep this')
    expect(d.state.outcome).toEqual({ kind: 'cancelled' })
    expect(d.mic.stops).toBe(1)
    expect(d.provider.closed).toBe(1)
    d.provider.on!.final('ignored')
    expect(d.text()).toBe('Keep this')
  })

  it('cancel while the browser still asks for the microphone never opens a stream', async () => {
    let allow!: () => void
    const mic = fakeMicrophone(() => new Promise<void>((r) => (allow = r)))
    const d = dictate({ mic })
    await settled()
    d.controls.cancel()
    allow()
    await settled()
    expect(d.state.outcome).toEqual({ kind: 'cancelled' })
    expect(d.state.grants).toBe(0)
    expect(d.provider.opened).toEqual([])
    expect(mic.stops).toBe(2)
  })

  it('keeps what is said while the stream opens and sends it first', async () => {
    let grant!: (g: DictationGrant) => void
    const d = dictate({ grant: () => new Promise((r) => (grant = r)) })
    await settled()
    d.mic.say(1)
    d.mic.say(2)
    grant(grantAt(Date.now()))
    await settled()
    d.mic.say(3)
    expect(d.provider.sent.map((p) => p[0])).toEqual([1, 2, 3])
  })

  it('accept pressed before the stream is open finishes as soon as it is', async () => {
    let grant!: (g: DictationGrant) => void
    const d = dictate({ grant: () => new Promise((r) => (grant = r)) })
    await settled()
    d.controls.accept()
    grant(grantAt(Date.now()))
    await settled()
    expect(d.provider.finished).toBe(1)
    d.provider.on!.final('Short.')
    await vi.advanceTimersByTimeAsync(QUIET_MS)
    expect(d.state.outcome).toMatchObject({ kind: 'accepted', text: 'Short.' })
  })
})

describe('when it goes wrong', () => {
  it('a blocked microphone fails with its line and never asks for a grant', async () => {
    const mic = fakeMicrophone(async () => Promise.reject(new DictationFailed('denied', 'Microphone access is blocked.')))
    const d = dictate({ before: 'Draft', mic })
    await settled()
    expect(d.state.outcome).toEqual({ kind: 'failed', problem: 'denied', message: 'Microphone access is blocked.' })
    expect(d.text()).toBe('Draft')
    expect(d.state.grants).toBe(0)
  })

  it("no key is the server's line, and the microphone is let go", async () => {
    const d = dictate({ grant: async () => Promise.reject(new DictationFailed('not-connected', 'Connect a Google API key.')) })
    await settled()
    expect(d.state.outcome).toEqual({ kind: 'failed', problem: 'not-connected', message: 'Connect a Google API key.' })
    expect(d.mic.stops).toBe(1)
    expect(d.provider.opened).toEqual([])
  })

  it("anything else at the start is a plain line, never the error's own text", async () => {
    const d = dictate({ grant: async () => Promise.reject(new Error('socket hang up at 10.0.0.1')) })
    await settled()
    expect(d.state.outcome).toEqual({ kind: 'failed', problem: 'unavailable', message: 'Dictation could not start. Try again in a moment.' })
  })

  it('a stream lost mid-sentence keeps what was heard, the last guess included, and says so', async () => {
    const d = dictate()
    await settled()
    d.provider.on!.final('First part.')
    d.provider.on!.interim('second')
    d.provider.on!.closed('lost')
    expect(d.state.outcome).toEqual({ kind: 'accepted', text: 'First part. second', caret: 18, notice: LOST_NOTICE })
    expect(d.mic.stops).toBe(1)
  })

  it('a stream that closes after accept is just the end', async () => {
    const d = dictate()
    await settled()
    d.provider.on!.interim('bye')
    d.controls.accept()
    d.provider.on!.closed('lost')
    expect(d.state.outcome).toEqual({ kind: 'accepted', text: 'bye', caret: 3 })
  })
})

describe('token expiry', () => {
  it('a token the provider refuses at the start gets one fresh grant', async () => {
    const d = dictate()
    d.provider.refuse = new Error('WS 1008: token expired')
    await settled()
    expect(d.state.grants).toBe(2)
    expect(d.provider.opened).toHaveLength(2)
    expect(d.state.listening).toBe(1)
    expect(d.state.outcome).toBeUndefined()
  })

  it('a grant already past its start time is not used: a fresh one is', async () => {
    let n = 0
    const d = dictate({ grant: async () => (n++ === 0 ? grantAt(Date.now(), { startBy: Date.now() - 1, token: 'stale' }) : grantAt(Date.now(), { token: 'fresh' })) })
    await settled()
    expect(d.provider.opened.map((g) => g.token)).toEqual(['fresh'])
    expect(d.state.listening).toBe(1)
  })

  it('a second refusal fails instead of asking forever', async () => {
    const provider = fakeProvider()
    const outcomes: DictationOutcome[] = []
    let grants = 0
    startDictation({
      before: 'x',
      after: '',
      microphone: null,
      grant: async () => (grants++, grantAt(Date.now())),
      transport: async () => ({ open: async () => Promise.reject(new Error('refused')) }),
      onText: () => {},
      onEnd: (o) => void outcomes.push(o),
    })
    await settled()
    expect(grants).toBe(2)
    expect(outcomes).toEqual([{ kind: 'failed', problem: 'unavailable', message: 'Dictation could not start. Try again in a moment.' }])
    expect(provider.opened).toEqual([])
  })

  it('accepts by itself just before the token runs out, keeping every word, and says why', async () => {
    const d = dictate()
    await settled()
    d.provider.on!.final('Ten minutes of talking.')
    d.provider.on!.interim('and')
    await vi.advanceTimersByTimeAsync(11 * 60_000 - EXPIRY_MARGIN_MS - 1)
    expect(d.provider.finished).toBe(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(d.provider.finished).toBe(1)
    d.provider.on!.final('and more.')
    await vi.advanceTimersByTimeAsync(QUIET_MS)
    expect(d.state.outcome).toEqual({ kind: 'accepted', text: 'Ten minutes of talking. and more.', caret: 33, notice: LIMIT_NOTICE })
  })

  it('the provider ending the session at its limit keeps the transcript and says why', async () => {
    const d = dictate()
    await settled()
    d.provider.on!.final('All of it.')
    d.provider.on!.closed('limit')
    expect(d.state.outcome).toEqual({ kind: 'accepted', text: 'All of it.', caret: 10, notice: LIMIT_NOTICE })
  })
})

describe('the end of a recording, for whoever reports it', () => {
  const onPlan =
    (token: string, maxSeconds = 300) =>
    async () =>
      grantAt(Date.now(), { via: 'plan', token, maxSeconds, expiresAt: Date.now() + maxSeconds * 1000 })

  it('reports how long it listened when it is accepted: up to Accept, not the wait for the last word', async () => {
    const d = dictate({ grant: onPlan('rec-1') })
    await settled()
    await vi.advanceTimersByTimeAsync(42_000)
    d.provider.on!.interim('still talking')
    d.controls.accept()
    expect(d.state.ended).toEqual([])
    await vi.advanceTimersByTimeAsync(SETTLE_MS)
    expect(d.state.outcome?.kind).toBe('accepted')
    expect(d.state.ended).toEqual([['rec-1', 42]])
  })

  it('reports a cancelled recording too: what it heard was sent', async () => {
    const d = dictate({ grant: onPlan('rec-2') })
    await settled()
    await vi.advanceTimersByTimeAsync(7_500)
    d.controls.cancel()
    expect(d.state.ended).toEqual([['rec-2', 7.5]])
    // Once: nothing after the end reports it again.
    d.controls.cancel()
    d.controls.accept()
    expect(d.state.ended).toHaveLength(1)
  })

  it('a grant whose stream never opened is reported as nothing heard, and the fresh one as itself', async () => {
    let n = 0
    const d = dictate({ grant: () => onPlan('rec-' + ++n)() })
    d.provider.refuse = new Error('token refused')
    await settled()
    expect(d.state.ended).toEqual([['rec-1', 0]])
    await vi.advanceTimersByTimeAsync(3_000)
    d.controls.cancel()
    expect(d.state.ended).toEqual([
      ['rec-1', 0],
      ['rec-2', 3],
    ])
  })

  it('a start that fails for good reports every grant it took, heard or not', async () => {
    let n = 0
    const provider = fakeProvider()
    const ended: string[] = []
    const refusing = { ...provider, transport: async () => ({ open: async () => Promise.reject(new Error('down')) }) }
    startDictation({
      before: '',
      after: '',
      microphone: fakeMicrophone().microphone,
      grant: () => onPlan('rec-' + ++n)(),
      transport: refusing.transport,
      onText: () => {},
      onGrantEnd: (grant, seconds) => void ended.push(grant.token + ':' + seconds),
      onEnd: () => {},
    })
    await settled()
    expect(ended).toEqual(['rec-1:0', 'rec-2:0'])
  })

  it('stops at the length the grant gives it, and says that length', async () => {
    const d = dictate({ grant: onPlan('rec-5', 300) })
    await settled()
    d.provider.on!.final('Five minutes of talking.')
    await vi.advanceTimersByTimeAsync(300_000 - EXPIRY_MARGIN_MS)
    expect(d.provider.finished).toBe(1)
    await vi.advanceTimersByTimeAsync(QUIET_MS)
    expect(d.state.outcome).toEqual({ kind: 'accepted', text: 'Five minutes of talking.', caret: 24, notice: 'Dictation stops after 5 minutes. Start it again to keep going.' })
    expect(d.state.ended).toEqual([['rec-5', 295]])
    expect(limitNotice()).toBe(LIMIT_NOTICE)
    expect(limitNotice({ maxSeconds: 40 })).toBe('Dictation stops after 40 seconds. Start it again to keep going.')
  })
})
