import { expect, it } from 'vite-plus/test'
import { groupWork, QUIET_BEFORE_NEXT_MS, type AgentBlock } from './chatWork'

const MIN = 60_000
const tool = (min: number): AgentBlock => ({ kind: 'tool', id: 't' + min, name: 'Bash', summary: 'npx tsc --noEmit', status: 'error', at: min * MIN }) as AgentBlock

it('a turn cut off by a message sent while it worked counts up to that message', () => {
  const g = groupWork([tool(1), tool(5)], 0, { at: 9 * MIN })
  expect(g.durationMs).toBe(9 * MIN)
})

// The bug: a turn whose box restarted overnight showed half a day of work once someone nudged it in the morning.
it('a turn that went quiet long before the next message stops at the last thing it did', () => {
  const nudge = { at: 13 * 60 * MIN + 48 * MIN }
  const g = groupWork([tool(1), tool(22)], 0, nudge)
  expect(QUIET_BEFORE_NEXT_MS).toBe(30 * MIN)
  expect(g.durationMs).toBe(22 * MIN)
  expect(g.parts).toHaveLength(1)
})

it('a turn that ended as failed keeps the time it recorded', () => {
  const end = { kind: 'turn', id: 'e', outcome: 'failed', durationMs: 4 * MIN, at: 4 * MIN } as AgentBlock
  const g = groupWork([tool(1), end], 0, { at: 600 * MIN })
  expect(g.durationMs).toBe(4 * MIN)
})
