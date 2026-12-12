// Dictation on Google's Gemini Transcribe Live 1 (docs/dictation.md), through Google's own SDK (@google/genai): one Live API session
// on the Worker's grant, an ephemeral token that already carries the model and its transcription setup, so this never sees the
// member's key. The microphone's PCM goes up as realtime input; interim and final transcripts come back in `serverContent`. Loaded
// only when a dictation starts (the SDK is large).
import { GoogleGenAI, Modality, type LiveServerMessage, type Session } from '@google/genai'
import { DICTATION_RATE, pcmBase64 } from './pcm'
import type { DictationTransport } from './session'

/** How long the session has to say it is set up before the attempt counts as failed. */
const SETUP_MS = 8000

export const googleTransport: DictationTransport = {
  async open(grant, on) {
    const ai = new GoogleGenAI({ apiKey: grant.token, httpOptions: { apiVersion: grant.apiVersion ?? 'v1beta' } })
    let session: Session | undefined
    let ready = false
    let closing = false
    let leaving = false
    let settle: { resolve: () => void; reject: (e: Error) => void } | undefined
    const setup = new Promise<void>((resolve, reject) => (settle = { resolve, reject }))
    const ended = (why: string) => {
      if (!ready) return settle!.reject(new Error('Google closed the stream before it was set up: ' + why))
      if (!closing) on.closed(leaving ? 'limit' : 'lost')
    }
    const onmessage = (m: LiveServerMessage) => {
      if (m.setupComplete) {
        ready = true
        settle!.resolve()
      }
      // The server is about to end the session (its ten minutes): what was heard stays.
      if (m.goAway) leaving = true
      const content = m.serverContent
      if (content?.interimInputTranscription?.text) on.interim(content.interimInputTranscription.text)
      // A final with no text clears the guess (silence the model heard as speech at first).
      if (content?.inputTranscription) on.final(content.inputTranscription.text ?? '')
    }
    const timer = setTimeout(() => settle!.reject(new Error('Google did not set the stream up in time')), SETUP_MS)
    try {
      session = await ai.live.connect({
        model: grant.model,
        // The token locks these; they are repeated so the session reads the same with a token that does not.
        config: { responseModalities: [Modality.TEXT], inputAudioTranscription: grant.languages.length ? { languageCodes: grant.languages } : {} },
        callbacks: { onmessage, onerror: () => ended('error'), onclose: (e) => ended(String(e?.code ?? 'closed')) },
      })
      await setup
    } catch (e) {
      closing = true
      session?.close()
      throw e
    } finally {
      clearTimeout(timer)
    }
    const live = session
    return {
      send: (pcm) => live.sendRealtimeInput({ audio: { data: pcmBase64(pcm), mimeType: `audio/pcm;rate=${DICTATION_RATE}` } }),
      finish: () => live.sendRealtimeInput({ audioStreamEnd: true }),
      close() {
        closing = true
        live.close()
      },
    }
  },
}
