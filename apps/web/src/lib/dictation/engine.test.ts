import { describe, expect, it } from 'vite-plus/test'
import { dictationEngine } from './engine'

describe('what dictation runs on', () => {
  it("is the plan where it is included, else the browser's own speech recognition, else nothing", () => {
    expect(dictationEngine({ provider: 'google', via: 'plan' }, true)).toBe('plan')
    expect(dictationEngine({ provider: 'google', via: 'none' }, true)).toBe('browser')
    expect(dictationEngine({ provider: 'google', via: 'none' })).toBe('none')
    // The mock app's scripted provider has no browser behind it.
    expect(dictationEngine({ provider: 'mock', via: 'none' }, true)).toBe('none')
  })
})
