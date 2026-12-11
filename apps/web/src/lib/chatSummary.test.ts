import { describe, expect, it } from 'vite-plus/test'
import type { Block } from '@dorks/shared'
import { chatHeading, chatStats, dollars, sentryIssueOf } from './chatSummary'

const user = (text: string): Block => ({ kind: 'user', id: 'u', text })
const turn = (durationMs: number, usage?: { input: number; output: number; cacheRead: number; cacheWrite: number; costUsd?: number }): Block => ({
  kind: 'turn',
  id: `t${durationMs}`,
  outcome: 'done',
  durationMs,
  at: 0,
  ...(usage ? { usage } : {}),
})

describe('chatStats', () => {
  it('adds up the time, tokens and cost of every turn', () => {
    const stats = chatStats([
      user('hi'),
      turn(6_000, { input: 10, output: 5, cacheRead: 100, cacheWrite: 5, costUsd: 0.1 }),
      turn(4_000, { input: 1, output: 1, cacheRead: 1, cacheWrite: 1, costUsd: 0.25 }),
    ])
    expect(stats.workedMs).toBe(10_000)
    expect(stats.tokens).toBe(124)
    expect(stats.costUsd).toBeCloseTo(0.35)
  })
  it('has no tokens or cost when the agent reports none', () => {
    expect(chatStats([user('hi'), turn(2_000)])).toEqual({ workedMs: 2_000 })
  })
})

describe('chatHeading', () => {
  it('is the title when there is one', () => expect(chatHeading('  Fix the reconnect ', [user('x')])).toBe('Fix the reconnect'))
  it('falls back to the first line of the first message', () => expect(chatHeading('', [user('\n  Fix the reconnect\nmore words')])).toBe('Fix the reconnect'))
  it('says New session before any message', () => expect(chatHeading(undefined, [])).toBe('New session'))
})

describe('dollars', () => {
  it('rounds to cents, and says so under a cent', () => {
    expect(dollars(0.4249)).toBe('$0.42')
    expect(dollars(0.004)).toBe('under $0.01')
    expect(dollars(240.6)).toBe('$241')
  })
})

describe('sentryIssueOf', () => {
  it('reads the issue a routine linked in the first message', () => {
    expect(sentryIssueOf([user('Investigate https://acme.sentry.io/issues/4518/?project=2 please')])).toEqual({ url: 'https://acme.sentry.io/issues/4518/', id: '4518' })
    expect(sentryIssueOf([user('see https://sentry.io/organizations/acme/issues/77')])?.id).toBe('77')
  })
  it('finds none in a plain message', () => expect(sentryIssueOf([user('fix the bug')])).toBeUndefined())
})
