import { beforeEach, describe, expect, it } from 'vite-plus/test'
import { hasUnseenPr } from './useOpenTabs'

const storage = new Map<string, string>()

beforeEach(() => {
  storage.clear()
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => void storage.set(k, v),
      removeItem: (k: string) => void storage.delete(k),
    },
  })
})

describe('hasUnseenPr', () => {
  const pr1 = 'https://github.com/acme/app/pull/1'
  const pr2 = 'https://github.com/acme/app/pull/2'

  it('is false when a new chat has no pull requests', () => {
    expect(hasUnseenPr('chat-1', [])).toBe(false)
  })

  it('is true when a new chat gets its first pull request', () => {
    expect(hasUnseenPr('chat-1', [pr1])).toBe(true)
  })

  it('is false once every pull request has already been seen, and true when a new one arrives', () => {
    storage.set('dorks.chat-details-tabs.v2.chat-1', JSON.stringify({ keys: [`pr:${pr1}`], selected: `pr:${pr1}`, prs: [pr1] }))
    expect(hasUnseenPr('chat-1', [pr1])).toBe(false)
    expect(hasUnseenPr('chat-1', [pr1, pr2])).toBe(true)
  })

  it('is false for legacy saved tabs that did not track seen PRs', () => {
    storage.set('dorks.chat-details-tabs.v2.chat-legacy', JSON.stringify({ keys: ['changes'], selected: 'changes' }))
    expect(hasUnseenPr('chat-legacy', [pr1])).toBe(false)
  })
})
