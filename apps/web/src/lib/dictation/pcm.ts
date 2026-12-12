// Microphone audio as the speech-to-text model takes it: 16 kHz mono 16-bit PCM in chunks of a tenth of a second. A browser that
// cannot open its audio context at 16 kHz (Firefox, for a microphone at another rate) hands over its own rate, averaged down here.
export const DICTATION_RATE = 16_000
/** A tenth of a second at 16 kHz: the chunk size Google's Live API asks for. */
export const CHUNK_FRAMES = 1600

/**
 * Packs a stream of float samples at `inputRate` into 16-bit chunks at 16 kHz. `push` takes whatever the audio thread hands over
 * (128 frames a time); `flush` emits what is left, shorter than a chunk.
 */
export function pcmChunker(inputRate: number, emit: (pcm: Int16Array) => void, frames = CHUNK_FRAMES) {
  const step = inputRate / DICTATION_RATE
  let chunk = new Int16Array(frames)
  let filled = 0
  // Downsampling: the samples of one output frame so far, and where the next frame starts in input samples.
  let sum = 0
  let count = 0
  let next = step
  let seen = 0
  const put = (sample: number) => {
    const s = Math.max(-1, Math.min(1, sample))
    chunk[filled++] = s < 0 ? s * 0x8000 : s * 0x7fff
    if (filled === frames) {
      emit(chunk)
      chunk = new Int16Array(frames)
      filled = 0
    }
  }
  return {
    push(samples: Float32Array) {
      if (step === 1) {
        for (let i = 0; i < samples.length; i++) put(samples[i]!)
        return
      }
      for (let i = 0; i < samples.length; i++) {
        sum += samples[i]!
        count++
        if (++seen >= next) {
          put(sum / count)
          sum = 0
          count = 0
          next += step
        }
      }
    },
    flush() {
      if (!filled) return
      emit(chunk.slice(0, filled))
      chunk = new Int16Array(frames)
      filled = 0
    },
  }
}

/** How loud a block of samples is, 0 to 1: its RMS on a curve that puts ordinary speech in the upper half and a quiet room near 0. */
export function levelOf(samples: Float32Array): number {
  if (!samples.length) return 0
  let sum = 0
  for (let i = 0; i < samples.length; i++) sum += samples[i]! * samples[i]!
  return Math.min(1, Math.sqrt(Math.sqrt(sum / samples.length)) * 1.8)
}

/** A voice-shaped level for a stream that hears no audio itself (the mock's script, the browser's recognition), `t` seconds in. */
export const voiceWobble = (t: number): number => Math.min(1, 0.3 + 0.3 * Math.abs(Math.sin(t * 9.1)) + 0.3 * Math.abs(Math.sin(t * 23.7 + 1)) * Math.abs(Math.sin(t * 3.3)))

/** 16-bit PCM as the base64 a JSON message carries. */
export function pcmBase64(pcm: Int16Array): string {
  const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength)
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}
