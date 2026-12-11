import { describe, expect, it, vi } from 'vite-plus/test'
import type { KeyboardEvent } from 'react'
import { onEnter } from './ChatComposer'
import { turnUnderway } from './SessionChat'

/** A key press in the composer's box, as React hands it to onKeyDown. */
function press(key: string, mods: { metaKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean; composing?: boolean } = {}) {
  const e = { key, metaKey: !!mods.metaKey, ctrlKey: !!mods.ctrlKey, shiftKey: !!mods.shiftKey, nativeEvent: { isComposing: !!mods.composing }, preventDefault: vi.fn() }
  return e as unknown as KeyboardEvent<HTMLTextAreaElement> & { preventDefault: ReturnType<typeof vi.fn> }
}

function keys(e: ReturnType<typeof press>, onQueue: unknown = () => {}) {
  const send = vi.fn()
  const queue = vi.fn()
  onEnter(e, send, onQueue, queue)
  return { send: send.mock.calls.length, queue: queue.mock.calls.length, prevented: e.preventDefault.mock.calls.length > 0 }
}

describe('the composer’s Enter', () => {
  it('⌘ Enter queues while a turn runs, and so does Ctrl Enter', () => {
    expect(keys(press('Enter', { metaKey: true }))).toEqual({ send: 0, queue: 1, prevented: true })
    expect(keys(press('Enter', { ctrlKey: true }))).toEqual({ send: 0, queue: 1, prevented: true })
  })
  it('Enter steers (sends now)', () => {
    expect(keys(press('Enter'))).toEqual({ send: 1, queue: 0, prevented: true })
  })
  it('⌘ Enter sends when nothing runs to queue behind', () => {
    expect(keys(press('Enter', { metaKey: true }), null)).toEqual({ send: 1, queue: 0, prevented: true })
  })
  it('leaves Shift Enter (a new line), an IME composition and other keys alone', () => {
    expect(keys(press('Enter', { shiftKey: true }))).toEqual({ send: 0, queue: 0, prevented: false })
    expect(keys(press('Enter', { metaKey: true, composing: true }))).toEqual({ send: 0, queue: 0, prevented: false })
    expect(keys(press('a', { metaKey: true }))).toEqual({ send: 0, queue: 0, prevented: false })
  })
})

describe('when ⌘ Enter queues', () => {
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
