// Dictation on ElevenLabs' Scribe v3 Live (docs/dictation.md): one WebSocket on the Worker's grant, whose `url` carries a single-use
// token and the settings, so this never sees Dorks' key. The microphone's PCM goes up; partial and committed transcripts come back.
import { scribeAudio, scribeFinish, scribeHeard } from '@dorks/shared/dictation'
import { pcmBase64 } from './pcm'
import type { DictationTransport } from './session'

/** How long the session has to say it started before the attempt counts as failed. */
const SETUP_MS = 8000

export const elevenlabsTransport: DictationTransport = {
  open: (grant, on) =>
    new Promise((resolve, reject) => {
      if (!grant.url) return reject(new Error('The grant names no stream'))
      const ws = new WebSocket(grant.url)
      let ready = false
      let over = false
      const send = (message: string) => {
        if (ws.readyState === WebSocket.OPEN) ws.send(message)
      }
      const close = () => {
        over = true
        clearTimeout(timer)
        ws.close()
      }
      const ended = (why: 'limit' | 'lost', detail: string) => {
        if (over) return
        close()
        if (ready) on.closed(why)
        else reject(new Error('ElevenLabs closed the stream before it started: ' + detail))
      }
      const timer = setTimeout(() => ended('lost', 'timed out'), SETUP_MS)
      ws.onmessage = (e) => {
        if (over) return
        const heard = scribeHeard(String(e.data))
        if (heard?.kind === 'interim') on.interim(heard.text)
        else if (heard?.kind === 'final') on.final(heard.text)
        else if (heard?.kind === 'ended') ended(heard.why === 'limit' ? 'limit' : 'lost', heard.code)
        else if (heard?.kind === 'ready' && !ready) {
          ready = true
          clearTimeout(timer)
          resolve({ send: (pcm) => send(scribeAudio(pcmBase64(pcm))), finish: () => send(scribeFinish()), close })
        }
      }
      ws.onclose = (e) => ended('lost', String(e.code))
    }),
}
