// What a member's dictation runs on, as Settings › Connections and the mic's tooltip say it (docs/dictation.md): the workspace's
// plan (Dorks' account with the provider), their own Google API key (which wins), the browser's own speech recognition when there
// is neither, or nothing.
import type { DictationSettings } from '@dorks/shared/dictation'

/**
 * What the next recording runs on. `browser`: neither the plan nor a key, and this browser has speech recognition of its own
 * (lib/dictation/browser.ts). A Worker older than the plan's dictation says only whether a key is saved.
 */
export type DictationEngine = 'plan' | 'key' | 'browser' | 'none'
export function dictationEngine(s: DictationSettings, browserSpeech = false): DictationEngine {
  const via = s.via ?? (s.connected ? 'key' : 'none')
  // The mock app's scripted provider has no browser behind it: without a key its mic opens the Connect dialog.
  return via === 'none' && browserSpeech && s.provider !== 'mock' ? 'browser' : via
}

export const ENGINE_LABELS = { plan: 'Included with your plan', key: 'Your Google API key', browser: "This browser's speech recognition", none: 'Not set up' } as const
