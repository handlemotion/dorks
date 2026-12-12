import { describe, expect, it } from 'vite-plus/test'
import type { Dork } from '@dorks/client'
import { forwardTo, mentionedDorks, primaryLabel, sendAction } from './sendRouting'

const key = (over: Partial<Parameters<typeof sendAction>[0]> = {}) => ({ key: 'Enter', shiftKey: false, metaKey: false, ctrlKey: false, altKey: false, ...over })
const idle = { busy: false, canQueue: true, secondary: true }
const busy = { busy: true, canQueue: true, secondary: true }

describe('sendAction', () => {
  it('sends with Enter, and goes to the secondary target with mod Enter', () => {
    expect(sendAction(key(), idle)).toBe('send')
    expect(sendAction(key({ metaKey: true }), idle)).toBe('secondary')
    expect(sendAction(key({ ctrlKey: true }), idle)).toBe('secondary')
  })

  it('queues with Enter while the agent works, and steers with Alt Enter', () => {
    expect(sendAction(key(), busy)).toBe('queue')
    expect(sendAction(key({ altKey: true }), busy)).toBe('steer')
    expect(sendAction(key({ metaKey: true }), busy)).toBe('secondary')
    expect(primaryLabel(busy)).toBe('Queue')
    expect(primaryLabel(idle)).toBe('Send')
  })

  it('without a secondary target, mod Enter is the primary', () => {
    expect(sendAction(key({ metaKey: true }), { ...idle, secondary: false })).toBe('send')
    expect(sendAction(key({ metaKey: true }), { ...busy, secondary: false })).toBe('queue')
  })

  it('sends now while busy when the chat cannot queue', () => {
    expect(sendAction(key(), { busy: true, canQueue: false, secondary: false })).toBe('send')
    expect(primaryLabel({ busy: true, canQueue: false })).toBe('Send')
  })

  it('leaves Shift Enter, other keys and IME composition to the field', () => {
    expect(sendAction(key({ shiftKey: true }), idle)).toBeNull()
    expect(sendAction(key({ key: 'a' }), idle)).toBeNull()
    expect(sendAction(key({ isComposing: true }), idle)).toBeNull()
  })
})

const dork = (over: Partial<Dork>): Dork => ({ id: 'x', title: 'x', repo: '', branch: '', provider: 'claude', state: 'idle', archived: false, lastActivityAt: 0, createdAt: 0, ...over }) as Dork
const dove = dork({ id: 'dove', title: 'Dove', mode: 'nerd', parentId: null })
const juno = dork({ id: 'juno', title: 'Juno', mode: 'nerd', parentId: null })
const older = dork({ id: 'w1', parentId: 'dove', repo: 'acme/api', buildId: 'b-api', createdAt: 1 })
const newer = dork({ id: 'w2', title: 'Invoices', parentId: 'dove', repo: 'acme/web', buildId: 'b-web', createdAt: 2 })
const all = [dove, juno, older, newer]

describe('send to a mention', () => {
  it('says which chat the message came from', () => {
    expect(forwardTo(' Look at this ', newer)).toBe('Look at this\n\n(from @[Invoices](dork:w2))')
  })
})

describe('mentionedDorks', () => {
  it('copies to the dorks mentioned, not to workers, the recipient or the sender', () => {
    const text = 'cc @[Dove](dork:dove) @[Juno](dork:juno) and @[Invoices](dork:w2)'
    expect(mentionedDorks(text, all, ['w2']).map((d) => d.id)).toEqual(['dove', 'juno'])
    expect(mentionedDorks(text, all, ['dove']).map((d) => d.id)).toEqual(['juno'])
  })
})
