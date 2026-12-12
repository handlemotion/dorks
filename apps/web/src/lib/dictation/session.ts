// One dictation, from the mic press to Accept or Cancel (docs/dictation.md): the member speaks, a provider's stream sends back what
// it hears, and the composer's text follows it live. Interim guesses replace each other; a final stretch replaces the guess and
// stays. Accept leaves the transcript in the field, Cancel puts back what was there. Nothing here keeps audio or text once it ends.
//
// No React and no browser API: the microphone, the grant and the provider's transport are handed in, so the tests drive it with fakes.
import type { DictationGrant } from '@dorks/shared/dictation'

/** What a provider's stream tells the session. */
export interface DictationEvents {
  /** The current guess at what is being said: replaces the last guess. */
  interim(text: string): void
  /** A finished stretch of speech: replaces the guess and stays. */
  final(text: string): void
  /** The stream ended without being asked to: `limit` when the provider's session ran out, `lost` for anything else. */
  closed(why: 'limit' | 'lost'): void
}

export interface DictationStream {
  /** 16 kHz mono 16-bit PCM, about a tenth of a second a call. */
  send(pcm: Int16Array): void
  /** No more audio: the provider finishes what it heard. */
  finish(): void
  close(): void
  /** A stream that makes its own input (the mock app's script) reports its level; a real one leaves that to the microphone. */
  level?(): number
}

/** A speech-to-text provider in the browser: opens one stream on a grant. Resolves once the stream takes audio. */
export interface DictationTransport {
  open(grant: DictationGrant, on: DictationEvents): Promise<DictationStream>
}

export interface Microphone {
  /** Asks for the microphone (the browser prompts on first use) and starts handing over audio. Rejects with DictationFailed. */
  start(onAudio: (pcm: Int16Array) => void): Promise<void>
  /** How loud the input is now, 0 to 1. */
  level(): number
  /** Hands over what is left and lets go of the microphone. Safe to call twice, and before `start` settles. */
  stop(): void
}

export type DictationProblem = 'denied' | 'no-microphone' | 'unsupported' | 'not-connected' | 'unavailable'

/** Why a dictation could not run, with the line to show. */
export class DictationFailed extends Error {
  constructor(
    readonly problem: DictationProblem,
    message: string,
  ) {
    super(message)
    this.name = 'DictationFailed'
  }
}

export type DictationOutcome =
  /** The transcript stays in the field as ordinary text. `notice`: why it stopped, when the member did not stop it. */
  { kind: 'accepted'; text: string; caret: number; notice?: string } | { kind: 'cancelled' } | { kind: 'failed'; problem: DictationProblem; message: string }

export interface DictationControls {
  /** Stop listening and keep the transcript. */
  accept(): void
  /** Stop listening and put back what was there. */
  cancel(): void
  level(): number
}

/** After Accept, how long the provider has to finish the stretch it was in the middle of... */
export const SETTLE_MS = 2000
/** ...and how long to wait for a late word when it was in the middle of nothing. */
export const QUIET_MS = 300
/** The session accepts by itself this long before its grant runs out, so the last words still come back. */
export const EXPIRY_MARGIN_MS = 5000
/** Audio kept while the stream opens (about ten seconds), so the first words are not lost. */
const MAX_QUEUED = 100

/** Why a recording was accepted by itself: its length, the provider's ten minutes or the shorter one the grant gives it. */
export function limitNotice(grant?: Pick<DictationGrant, 'maxSeconds'>): string {
  const seconds = grant?.maxSeconds ?? 600
  const minutes = Math.round(seconds / 60)
  return `Dictation stops after ${seconds < 60 ? `${seconds} seconds` : minutes === 1 ? 'a minute' : `${minutes} minutes`}. Start it again to keep going.`
}
export const LIMIT_NOTICE = limitNotice()
export const LOST_NOTICE = 'Dictation stopped: the connection was lost. What you said so far is in the box.'
const START_FAILED = 'Dictation could not start. Try again in a moment.'

/** The field's text with what was said put in at the caret: a space on either side where the words would otherwise touch. */
export function composeDictation(before: string, spoken: readonly string[], after: string): { text: string; caret: number } {
  const said = spoken
    .map((s) => s.trim())
    .filter(Boolean)
    .join(' ')
  if (!said) return { text: before + after, caret: before.length }
  const head = before + (before && !/\s$/.test(before) ? ' ' : '') + said
  return { text: head + (after && !/^[\s.,;:!?)\]}]/.test(after) ? ' ' : '') + after, caret: head.length }
}

export function startDictation(o: {
  /** The field's text before and after the caret (or the selection, which the transcript replaces). */
  before: string
  after: string
  /** null: the transport makes its own audio (the mock app). */
  microphone: Microphone | null
  /** A fresh grant from the server. Rejects with DictationFailed when it has a line of its own (no key, a refused key). */
  grant: () => Promise<DictationGrant>
  transport: (grant: DictationGrant) => Promise<DictationTransport>
  /** The field's whole text, each time the transcript changes. */
  onText: (text: string) => void
  /** The stream is open: what is said from now on comes back. */
  onListening?: () => void
  /**
   * A grant is done with, after this many seconds of audio went to the provider on it (0 when its stream never opened). Called once
   * for every grant `grant` handed over, so whoever reports recordings hears of each one's end.
   */
  onGrantEnd?: (grant: DictationGrant, seconds: number) => void
  onEnd: (outcome: DictationOutcome) => void
  now?: () => number
}): DictationControls {
  const now = o.now ?? Date.now
  let phase: 'starting' | 'listening' | 'finishing' | 'over' = 'starting'
  const finals: string[] = []
  let interim = ''
  let stream: DictationStream | undefined
  let queued: Int16Array[] = []
  let acceptAsked = false
  let notice: string | undefined
  let settle: ReturnType<typeof setTimeout> | undefined
  let expiry: ReturnType<typeof setTimeout> | undefined
  /** The grant the open stream runs on, and the stretch of time whose audio went to it. */
  let granted: DictationGrant | undefined
  let microphoneSince: number | undefined
  let heardSince: number | undefined
  let heardUntil: number | undefined
  const release = (seconds: number) => {
    const grant = granted
    granted = undefined
    if (grant) o.onGrantEnd?.(grant, Math.max(0, seconds))
  }

  /** Read through a call: the phase moves while the start below waits. */
  const over = () => phase === 'over'
  const composed = () => composeDictation(o.before, [...finals, interim], o.after)
  const render = () => o.onText(composed().text)
  const end = (outcome: DictationOutcome) => {
    if (phase === 'over') return
    phase = 'over'
    clearTimeout(settle)
    clearTimeout(expiry)
    queued = []
    o.microphone?.stop()
    stream?.close()
    release(heardSince === undefined ? 0 : ((heardUntil ?? now()) - heardSince) / 1000)
    o.onEnd(outcome)
  }
  const keep = () => end({ kind: 'accepted', ...composed(), ...(notice ? { notice } : {}) })
  const settleIn = (ms: number) => {
    clearTimeout(settle)
    settle = setTimeout(keep, ms)
  }

  const events: DictationEvents = {
    interim(text) {
      if (phase === 'over') return
      interim = text.trim()
      render()
      // Still hearing the end of it after Accept: give the final its time again.
      if (phase === 'finishing') settleIn(SETTLE_MS)
    },
    final(text) {
      if (phase === 'over') return
      if (text.trim()) finals.push(text.trim())
      interim = ''
      render()
      if (phase === 'finishing') settleIn(QUIET_MS)
    },
    closed(why) {
      if (phase === 'over') return
      // What was heard stays, the last guess included. Asked to finish, a close is just the end.
      if (phase !== 'finishing') notice = why === 'limit' ? limitNotice(granted) : LOST_NOTICE
      keep()
    },
  }

  const onAudio = (pcm: Int16Array) => {
    if (phase === 'over') return
    if (stream) return stream.send(pcm)
    queued.push(pcm)
    if (queued.length > MAX_QUEUED) queued.shift()
  }

  const finish = () => {
    if (phase !== 'listening') return
    phase = 'finishing'
    heardUntil = now()
    // The microphone hands over its last audio as it stops, before the stream is told there is no more.
    o.microphone?.stop()
    stream!.finish()
    settleIn(interim ? SETTLE_MS : QUIET_MS)
  }

  /** The stream on a grant; a grant that ran out or was refused (a slow permission prompt, a clock) gets one fresh one. */
  const open = async (): Promise<DictationStream> => {
    for (let attempt = 0; ; attempt++) {
      const grant = await o.grant()
      try {
        if (now() >= grant.startBy) throw new Error('the grant ran out before the stream opened')
        const opened = await (await o.transport(grant)).open(grant, events)
        granted = grant
        clearTimeout(expiry)
        expiry = setTimeout(
          () => {
            notice = limitNotice(grant)
            finish()
          },
          Math.max(0, grant.expiresAt - now() - EXPIRY_MARGIN_MS),
        )
        return opened
      } catch (e) {
        // Nothing was heard on it, and whoever reports it is told so.
        o.onGrantEnd?.(grant, 0)
        if (attempt > 0 || e instanceof DictationFailed || over()) throw e
      }
    }
  }

  void (async () => {
    try {
      await o.microphone?.start(onAudio)
      // Cancelled while the browser asked: `end` could not stop a microphone that had not started yet.
      if (over()) return o.microphone?.stop()
      microphoneSince = now()
      const opened = await open()
      if (over()) {
        opened.close()
        return release(0)
      }
      stream = opened
      phase = 'listening'
      // What was said while the stream opened goes up too, as far back as the queue reaches.
      heardSince = Math.max(microphoneSince, now() - MAX_QUEUED * 100)
      for (const pcm of queued) opened.send(pcm)
      queued = []
      o.onListening?.()
      if (acceptAsked) finish()
    } catch (e) {
      clearTimeout(expiry)
      o.onText(o.before + o.after)
      end(e instanceof DictationFailed ? { kind: 'failed', problem: e.problem, message: e.message } : { kind: 'failed', problem: 'unavailable', message: START_FAILED })
    }
  })()

  return {
    accept() {
      if (phase === 'starting') acceptAsked = true
      else finish()
    },
    cancel() {
      if (phase === 'over') return
      o.onText(o.before + o.after)
      end({ kind: 'cancelled' })
    },
    level: () => (phase === 'over' ? 0 : (stream?.level?.() ?? o.microphone?.level() ?? 0)),
  }
}
