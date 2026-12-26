/** How long a text the recording wrote may still come back from the field as if it had been typed. */
const ECHO_MS = 1000;

const join = (a: string, b: string) => (a && b && !/\s$/.test(a) && !/^[\s.,!?;:]/.test(b) ? `${a} ${b}` : a + b);

/**
 * A composer's draft while a recording writes into it (the iPhone's; docs/dictation.md). Speech is only ever added after what is
 * there: the transcriber's current guess is replaced as it changes, and everything else, typed before or during the recording, stays.
 */
export class DictationDraft {
  /** The latest text the recording wrote, or that was typed over it. */
  text: string;
  #before: string;
  #guess = "";
  /** Typed after the guess while it could still change. */
  #after = "";
  #echoes: { text: string; at: number }[] = [];

  constructor(text: string) {
    this.text = this.#before = text;
  }

  /** The transcriber's guess at what is being said, instead of its last one. Returns the draft. */
  interim(guess: string, now = Date.now()): string {
    this.#guess = guess.trim();
    return this.#write(join(this.#before, this.#guess) + this.#after, now);
  }

  /** What was said, for good (empty: the guess was silence). Returns the draft. */
  final(said: string, now = Date.now()): string {
    this.#before = join(this.#before, said.trim()) + this.#after;
    this.#guess = this.#after = "";
    return this.#write(this.#before, now);
  }

  /** The field says its text changed. False when that is only the recording's own writing coming back, which is not to be kept. */
  typed(text: string, now = Date.now()): boolean {
    this.#echoes = this.#echoes.filter((e) => now - e.at < ECHO_MS);
    const echo = this.#echoes.findIndex((e) => e.text === text);
    if (echo >= 0) {
      this.#echoes.splice(0, echo + 1);
      return false;
    }
    if (text === this.text) return false;
    const at = this.#guess ? text.lastIndexOf(this.#guess) : -1;
    this.#before = at < 0 ? text : text.slice(0, at);
    this.#after = at < 0 ? "" : text.slice(at + this.#guess.length);
    this.text = text;
    return true;
  }

  #write(text: string, now: number): string {
    if (text !== this.text) this.#echoes.push({ text, at: now });
    return (this.text = text);
  }
}

/** Loudness of a chunk of 16 kHz mono PCM as waveform bars, 0 (silence) to 1, one for each `samples` (50 ms by default). */
export function pcmLevels(bytes: Uint8Array, samples = 800): number[] {
  const pcm = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = Math.floor(bytes.byteLength / 2);
  const bars = Math.max(1, Math.round(count / samples));
  if (!count) return [];
  return Array.from({ length: bars }, (_, bar) => {
    const from = Math.floor((bar * count) / bars);
    const to = Math.floor(((bar + 1) * count) / bars);
    let sum = 0;
    for (let i = from; i < to; i++) sum += (pcm.getInt16(i * 2, true) / 32768) ** 2;
    // Speech sits between about -50 and -15 dB: that range fills the bar.
    const db = 10 * Math.log10(sum / Math.max(1, to - from) + 1e-10);
    return Math.min(1, Math.max(0, (db + 50) / 35));
  });
}
