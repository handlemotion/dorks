import { describe, expect, it } from 'vite-plus/test'
import { turnUnderway } from './SessionChat'

describe('when Alt Enter queues', () => {
  it('queues right after a send, while the thread shows the agent starting and the server still reads idle', () => {
    // Instant send (#850) frees the composer at once: the session's state catches up a moment later.
    expect(turnUnderway('idle', true)).toBe(true)
    expect(turnUnderway('sleeping', true)).toBe(true)
  })
  it('queues while the server says a turn runs or is about to', () => {
    for (const state of ['working', 'creating', 'waking'] as const) expect(turnUnderway(state, false)).toBe(true)
  })
  it('sends now when nothing runs and nothing was just sent', () => {
    for (const state of ['idle', 'sleeping', 'error'] as const) expect(turnUnderway(state, false)).toBe(false)
  })
})
