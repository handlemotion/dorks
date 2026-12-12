import { describe, expect, it } from 'vite-plus/test'
import type { DictationSettings } from '@dorks/shared/dictation'
import { dictationEngine, ENGINE_LABELS } from './engine'

const settings = (over: Partial<DictationSettings>): DictationSettings => ({ provider: 'google', connected: false, ...over })

describe('what dictation runs on', () => {
  it('is what the server says, and whether a key is saved for a server that does not say', () => {
    expect(dictationEngine(settings({ via: 'plan' }))).toBe('plan')
    // Their own key wins on a workspace whose plan includes dictation too: the server says so.
    expect(dictationEngine(settings({ connected: true, via: 'key' }))).toBe('key')
    expect(dictationEngine(settings({ via: 'none' }))).toBe('none')
    expect(dictationEngine(settings({ connected: true }))).toBe('key')
    expect(dictationEngine(settings({}))).toBe('none')
  })

  it('reads as one of three in Settings', () => {
    expect(ENGINE_LABELS).toEqual({ plan: 'Included with your plan', key: 'Your Google API key', none: 'Not set up' })
  })
})
