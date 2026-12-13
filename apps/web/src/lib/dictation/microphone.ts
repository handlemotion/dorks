// The browser's microphone as 16 kHz PCM, with its level for the waveform. Capture is Speechmatics' browser-audio-input: its
// PCMRecorder asks for the microphone, reads it on an AudioWorklet and keeps an analyser. The audio context is opened at 16 kHz so
// the browser resamples. The microphone is asked for only here, when the member presses the mic, and let go of in `stop`.
import { PCMRecorder } from '@speechmatics/browser-audio-input'
import { DICTATION_RATE, levelOf, pcmChunker } from './pcm'
import { DictationFailed, type Microphone } from './session'

const DENIED = "Dorks can't hear you: microphone access is blocked. Allow it for this site in your browser, or for Dorks in System Settings › Privacy & Security › Microphone, then try again."
const NO_MICROPHONE = 'No microphone found. Connect one and try again.'
const UNSUPPORTED = 'This browser cannot record audio here.'

/** getUserMedia's refusals (and the recorder's own failures) as the composer's lines. */
/**
 * The worklet's URL, a file of its own and never inlined: the desktop app's CSP loads scripts from 'self' only. Resolved only when the
 * mic is pressed: Vite writes it as `new URL(file, import.meta.url)`, which throws where a chunk runs from a blob: URL (the iPhone
 * app's thread, apps/mobile/scripts/prepare-thread.mjs), and at a module's top level that took the whole thread down.
 */
const workletUrl = () => import('@speechmatics/browser-audio-input/pcm-audio-worklet.min.js?url&no-inline').then((m) => m.default)

export function microphoneProblem(e: unknown): DictationFailed {
  const name = (e as { name?: unknown } | null)?.name
  if (name === 'NotAllowedError' || name === 'SecurityError') return new DictationFailed('denied', DENIED)
  if (name === 'NotFoundError' || name === 'OverconstrainedError' || name === 'NotReadableError') return new DictationFailed('no-microphone', NO_MICROPHONE)
  return new DictationFailed('unsupported', UNSUPPORTED)
}

export function browserMicrophone(): Microphone {
  let recorder: PCMRecorder | undefined
  let context: AudioContext | undefined
  let pack: ReturnType<typeof pcmChunker> | undefined
  let samples: Float32Array<ArrayBuffer> | undefined
  let stopped = false
  const release = () => {
    recorder?.stopRecording()
    recorder = undefined
    void context?.close().catch(() => {})
    context = undefined
  }
  const record = async (rate: number | undefined, onAudio: (pcm: Int16Array) => void) => {
    context = new AudioContext(rate ? { sampleRate: rate } : undefined)
    const chunks = pcmChunker(context.sampleRate, onAudio)
    recorder = new PCMRecorder(await workletUrl())
    recorder.addEventListener('audio', (e) => chunks.push(e.data))
    await recorder.startRecording({ audioContext: context, recordingOptions: { channelCount: 1 } })
    pack = chunks
  }
  return {
    async start(onAudio) {
      if (!navigator.mediaDevices?.getUserMedia || typeof AudioWorkletNode === 'undefined') throw new DictationFailed('unsupported', UNSUPPORTED)
      try {
        await record(DICTATION_RATE, onAudio)
      } catch (e) {
        release()
        // Firefox cannot join a microphone to a context at another rate: take its own rate and average it down.
        if ((e as { name?: unknown } | null)?.name !== 'NotSupportedError') throw microphoneProblem(e)
        try {
          await record(undefined, onAudio)
        } catch (again) {
          release()
          throw microphoneProblem(again)
        }
      }
      if (stopped) release()
    },
    level() {
      const analyser = recorder?.analyser
      if (!analyser) return 0
      if (samples?.length !== analyser.fftSize) samples = new Float32Array(analyser.fftSize)
      analyser.getFloatTimeDomainData(samples)
      return levelOf(samples)
    },
    stop() {
      if (stopped) return
      stopped = true
      pack?.flush()
      release()
    },
  }
}
