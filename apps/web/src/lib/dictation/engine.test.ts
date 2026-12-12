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

  it("falls back to the browser's own speech recognition only when there is neither a plan nor a key", () => {
    expect(dictationEngine(settings({ via: 'none' }), true)).toBe('browser')
    expect(dictationEngine(settings({}), true)).toBe('browser')
    expect(dictationEngine(settings({ via: 'plan' }), true)).toBe('plan')
    expect(dictationEngine(settings({ connected: true, via: 'key' }), true)).toBe('key')
    // The mock app's scripted provider keeps its Connect dialog.
    expect(dictationEngine(settings({ provider: 'mock', via: 'none' }), true)).toBe('none')
  })

  it('has a line for each', () => {
    expect(ENGINE_LABELS).toEqual({ plan: 'Included with your plan', key: 'Your Google API key', browser: "This browser's speech recognition", none: 'Not set up' })
  })
})
