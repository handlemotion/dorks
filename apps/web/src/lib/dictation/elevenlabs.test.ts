import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test'
import type { DictationGrant } from '@dorks/shared/dictation'
import { elevenlabsTransport } from './elevenlabs'

class Socket {
  static OPEN = 1
  static last: Socket
  readyState = 1
  sent: object[] = []
  closed = 0
  onmessage?: (e: { data: string }) => void
  onclose?: (e: { code: number }) => void
  constructor(readonly url: string) {
    Socket.last = this
  }
  send = (m: string) => void this.sent.push(JSON.parse(m))
  close = () => void this.closed++
  say = (m: object) => this.onmessage!({ data: JSON.stringify(m) })
}
const grant: DictationGrant = { provider: 'elevenlabs', model: 'scribe_v3_live', token: 't', url: 'wss://api.elevenlabs.io/x?token=t', startBy: 0, expiresAt: 0, languages: [] }
const heard = () => {
  const log: string[] = []
  return { log, on: { interim: (t: string) => void log.push('interim:' + t), final: (t: string) => void log.push('final:' + t), closed: (why: string) => void log.push('closed:' + why) } }
}
async function open(on = heard().on) {
  const opening = elevenlabsTransport.open(grant, on)
  Socket.last.say({ message_type: 'session_started' })
  return { stream: await opening, ws: Socket.last }
}
beforeEach(() => void vi.stubGlobal('WebSocket', Socket))
afterEach(() => void vi.unstubAllGlobals())

it('streams audio on the address the grant gives, and commits what is left at the end', async () => {
  const { stream, ws } = await open()
  expect(ws.url).toBe(grant.url)
  stream.send(new Int16Array([1, 2]))
  stream.finish()
  expect(ws.sent).toEqual([
    { message_type: 'input_audio_chunk', audio_base_64: btoa(String.fromCharCode(1, 0, 2, 0)), commit: false, sample_rate: 16000 },
    { message_type: 'input_audio_chunk', audio_base_64: '', commit: true, sample_rate: 16000 },
  ])
})

it('hands over guesses and finals, and a commit of nothing ends nothing', async () => {
  const h = heard()
  const { ws } = await open(h.on)
  ws.say({ message_type: 'partial_transcript', text: 'run the' })
  ws.say({ message_type: 'committed_transcript', text: 'Run the tests.' })
  ws.say({ message_type: 'commit_throttled', error: 'x' })
  expect(h.log).toEqual(['interim:run the', 'final:Run the tests.'])
  expect(ws.closed).toBe(0)
})

it('says once why a stream ended, and nothing when we closed it', async () => {
  const limit = heard()
  const a = await open(limit.on)
  a.ws.say({ message_type: 'session_time_limit_exceeded', error: 'x' })
  a.ws.onclose!({ code: 1000 })
  expect(limit.log).toEqual(['closed:limit'])
  const lost = heard()
  ;(await open(lost.on)).ws.onclose!({ code: 1006 })
  expect(lost.log).toEqual(['closed:lost'])
  const ours = heard()
  const c = await open(ours.on)
  c.stream.close()
  c.ws.onclose!({ code: 1000 })
  expect(ours.log).toEqual([])
})

it('a token refused before the session starts fails the open', async () => {
  const opening = elevenlabsTransport.open(grant, heard().on)
  Socket.last.say({ message_type: 'auth_error', error: 'x' })
  await expect(opening).rejects.toThrow(/before it started: auth_error/)
  expect(Socket.last.closed).toBe(1)
})
