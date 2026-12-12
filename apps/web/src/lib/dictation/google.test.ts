import { beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import type { DictationGrant } from '@dorks/shared/dictation'

type Callbacks = { onmessage: (m: object) => void; onerror: () => void; onclose: (e: { code: number }) => void }
const sdk = { clients: [] as object[], connects: [] as { model: string; config: object; callbacks: Callbacks }[], inputs: [] as object[], closed: 0 }
vi.mock('@google/genai', () => ({
  Modality: { TEXT: 'TEXT' },
  GoogleGenAI: class {
    constructor(options: object) {
      sdk.clients.push(options)
    }
    live = {
      connect: async (params: { model: string; config: object; callbacks: Callbacks }) => {
        sdk.connects.push(params)
        return { sendRealtimeInput: (input: object) => void sdk.inputs.push(input), close: () => void sdk.closed++ }
      },
    }
  },
}))
const { googleTransport } = await import('./google')

const grant: DictationGrant = { provider: 'google', model: 'gemini-transcribe-live-1', token: 'auth_tokens/abc', apiVersion: 'v1beta', startBy: 0, expiresAt: 0, languages: ['en-US'] }
const heard = () => {
  const log: string[] = []
  return { log, on: { interim: (t: string) => void log.push('interim:' + t), final: (t: string) => void log.push('final:' + t), closed: (why: string) => void log.push('closed:' + why) } }
}
/** Opens a stream and answers the setup, as Google does. */
async function open(on = heard().on) {
  const opening = googleTransport.open(grant, on)
  await vi.waitFor(() => expect(sdk.connects).toHaveLength(1))
  sdk.connects[0]!.callbacks.onmessage({ setupComplete: {} })
  return { stream: await opening, say: sdk.connects[0]!.callbacks }
}

beforeEach(() => Object.assign(sdk, { clients: [], connects: [], inputs: [], closed: 0 }))

describe('the Google transport', () => {
  it("connects with the token as the key, on the grant's model, for text transcripts with the language hints", async () => {
    await open()
    expect(sdk.clients).toEqual([{ apiKey: 'auth_tokens/abc', httpOptions: { apiVersion: 'v1beta' } }])
    expect(sdk.connects[0]!.model).toBe('gemini-transcribe-live-1')
    expect(sdk.connects[0]!.config).toEqual({ responseModalities: ['TEXT'], inputAudioTranscription: { languageCodes: ['en-US'] } })
  })

  it('sends audio as 16 kHz PCM and says when there is no more', async () => {
    const { stream } = await open()
    stream.send(new Int16Array([1, 2]))
    stream.finish()
    expect(sdk.inputs).toEqual([{ audio: { data: btoa(String.fromCharCode(1, 0, 2, 0)), mimeType: 'audio/pcm;rate=16000' } }, { audioStreamEnd: true }])
  })

  it('turns interim and final input transcriptions into guesses and finals', async () => {
    const h = heard()
    const { say } = await open(h.on)
    say.onmessage({ serverContent: { interimInputTranscription: { text: 'hello wor' } } })
    say.onmessage({ serverContent: { inputTranscription: { text: 'Hello world.', languageCode: 'en-US' } } })
    say.onmessage({ serverContent: { inputTranscription: {} } })
    say.onmessage({ serverContent: { turnComplete: true } })
    expect(h.log).toEqual(['interim:hello wor', 'final:Hello world.', 'final:'])
  })

  it('a close Google announced is the session limit; any other is a lost stream; our own close is silent', async () => {
    const limit = heard()
    const a = await open(limit.on)
    a.say.onmessage({ goAway: { timeLeft: '5s' } })
    a.say.onclose({ code: 1000 })
    expect(limit.log).toEqual(['closed:limit'])

    Object.assign(sdk, { connects: [] })
    const lost = heard()
    const b = await open(lost.on)
    b.say.onclose({ code: 1006 })
    expect(lost.log).toEqual(['closed:lost'])

    Object.assign(sdk, { connects: [] })
    const ours = heard()
    const c = await open(ours.on)
    c.stream.close()
    c.say.onclose({ code: 1000 })
    expect(ours.log).toEqual([])
    expect(sdk.closed).toBe(1)
  })

  it('a stream Google closes before it is set up (a spent or expired token) fails the open', async () => {
    const opening = googleTransport.open(grant, heard().on)
    await vi.waitFor(() => expect(sdk.connects).toHaveLength(1))
    sdk.connects[0]!.callbacks.onclose({ code: 1008 })
    await expect(opening).rejects.toThrow(/before it was set up: 1008/)
    expect(sdk.closed).toBe(1)
  })
})
