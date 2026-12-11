import { describe, expect, it } from 'vite-plus/test'
import type { Block } from '@dorks/shared'
import { chatHeading, chatStats, dollars, runStart, sentryIssueOf } from './chatSummary'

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
  it("adds the running turn's total so far to the finished turns'", () => {
    const done = turn(6_000, { input: 10, output: 5, cacheRead: 100, cacheWrite: 5, costUsd: 0.1 })
    const live = { input: 1, output: 2, cacheRead: 30, cacheWrite: 0, costUsd: 0.02 }
    const stats = chatStats([user('hi'), done, user('more')], live)
    expect(stats.tokens).toBe(120 + 33)
    expect(stats.costUsd).toBeCloseTo(0.12)
    // A first turn, nothing finished yet: the line is not at zero.
    expect(chatStats([user('hi')], live)).toEqual({ workedMs: 0, tokens: 33, costUsd: 0.02 })
  })
  it('keeps the last known cost when the running turn has tokens and no price', () => {
    const done = turn(6_000, { input: 10, output: 5, cacheRead: 100, cacheWrite: 5, costUsd: 0.1 })
    expect(chatStats([done], { input: 1, output: 2, cacheRead: 30, cacheWrite: 0 })).toEqual({ workedMs: 6_000, tokens: 153, costUsd: 0.1 })
    expect(chatStats([user('hi')], { input: 1, output: 2, cacheRead: 30, cacheWrite: 0 })).toEqual({ workedMs: 0, tokens: 33 })
  })
  it('has no tokens or cost when the agent reports none', () => {
    expect(chatStats([user('hi'), turn(2_000)])).toEqual({ workedMs: 2_000 })
  })
})

describe('runStart', () => {
  const sent = (at: number): Block => ({ kind: 'user', id: `u${at}`, text: 'go', at })
  const said = (at: number): Block => ({ kind: 'assistant', id: `a${at}`, text: 'On it.', streaming: false, at })
  it('is the first message of the running turn, not one sent to steer it', () => expect(runStart([sent(1_000), said(2_000), sent(9_000), said(9_500)])).toBe(1_000))
  it('starts after the last finished turn', () => expect(runStart([sent(1_000), turn(500), sent(5_000), said(6_000)])).toBe(5_000))
  it("is the agent's first step when an event woke it with no message", () => expect(runStart([sent(1_000), turn(500), said(7_000), said(8_000)])).toBe(7_000))
  it('is when the worker was made, before its first message is in the transcript', () => {
    expect(runStart([], 400)).toBe(400)
    expect(runStart([sent(1_000), turn(500)], 400)).toBeUndefined()
  })
})

describe('chatHeading', () => {
  it('is the title when there is one', () => expect(chatHeading('  Fix the reconnect ', [user('x')])).toBe('Fix the reconnect'))
  it('falls back to the first line of the first message', () => expect(chatHeading('', [user('\n  Fix the reconnect\nmore words')])).toBe('Fix the reconnect'))
  it('says New session before any message', () => expect(chatHeading(undefined, [])).toBe('New session'))
  it('cuts a very long first line at a word, with an ellipsis', () => {
    const heading = chatHeading('', [user(`${'Tighten the new session prompt spacing '.repeat(4)}everywhere`)])
    expect(heading.length).toBeLessThanOrEqual(120)
    expect(heading).toMatch(/(spacing|prompt|session|new|the|Tighten)…$/)
  })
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
