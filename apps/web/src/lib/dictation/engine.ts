// What a member's dictation runs on, as Settings › Connections and the mic's tooltip say it (docs/dictation.md): the workspace's
// plan (Dorks' account with the provider), their own Google API key (which wins), or nothing yet.
import type { DictationSettings } from '@dorks/shared/dictation'

/** What the server would run the next recording on. A Worker older than the plan's dictation says only whether a key is saved. */
export type DictationEngine = 'plan' | 'key' | 'none'
export const dictationEngine = (s: DictationSettings): DictationEngine => s.via ?? (s.connected ? 'key' : 'none')

export const ENGINE_LABELS = { plan: 'Included with your plan', key: 'Your Google API key', none: 'Not set up' } as const
