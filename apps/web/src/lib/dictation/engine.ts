// What a member's dictation runs on, as the mic's tooltip says it (docs/dictation.md): the workspace's plan (Dorks' account with the
// provider), the browser's own speech recognition when the plan has none, or nothing.
import type { DictationSettings } from '@dorks/shared/dictation'

/** What the next recording runs on. `browser`: not on the plan, and this browser has speech recognition of its own (browser.ts). */
export type DictationEngine = 'plan' | 'browser' | 'none'
export function dictationEngine(s: DictationSettings, browserSpeech = false): DictationEngine {
  if (s.via === 'plan') return 'plan'
  // The mock app's scripted provider has no browser behind it.
  return browserSpeech && s.provider !== 'mock' ? 'browser' : 'none'
}

export const ENGINE_LABELS = { plan: 'Included with your plan', browser: "This browser's speech recognition" } as const

/** The line under the composer when there is nothing to run a recording on. */
export const NO_ENGINE = 'Dictation is included with Dorks Teams. Without it, use a browser with speech recognition, like Chrome.'
