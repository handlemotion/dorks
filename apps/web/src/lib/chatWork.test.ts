import { describe, expect, it } from 'vite-plus/test'
import type { Block, ShipView } from '@dorks/shared'
import { groupWork, QUIET_BEFORE_NEXT_MS, splitEntries, withoutSettledCards, type AgentBlock } from './chatWork'

const MIN = 60_000
const tool = (min: number): AgentBlock => ({ kind: 'tool', id: 't' + min, name: 'Bash', summary: 'npx tsc --noEmit', status: 'error', at: min * MIN }) as AgentBlock
const user = (id: string, text: string, at: number): Block => ({ kind: 'user', id, text, at })
const assistant = (id: string, text: string, opts: { final?: boolean; streaming?: boolean; at?: number } = {}): Block => ({
  kind: 'assistant',
  id,
  text,
  streaming: opts.streaming ?? false,
  ...(opts.final ? { final: true } : {}),
  at: opts.at ?? 1,
})
const turnEnd = (id: string, finalId?: string, at = 10): Block => ({ kind: 'turn', id, outcome: 'done', finalId, durationMs: 5000, at })
const ship = (id: string, num = 1194): Block => ({
  kind: 'ship',
  id,
  at: 11,
  ship: {
    id: 1,
    repo: 'acme/app',
    number: num,
    url: `https://github.com/acme/app/pull/${num}`,
    baseRef: 'main',
    sha: 'abcdef1234567890',
    status: 'watching',
    startedAt: 11,
    stages: [{ id: 'ci', kind: 'workflow', name: 'CI', state: 'running', startedAt: 11 }],
  } as ShipView,
})
const wake = (id: string, text = '## acme/app#1194: Sync\n- closed: Merged into main'): Block => ({
  kind: 'notice',
  id,
  level: 'info',
  text,
  hook: { type: 'notify', kinds: ['closed'], prs: [{ repo: 'acme/app', number: 1194 }], text },
  at: 12,
})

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

it('keeps only the setup cards that still ask', () => {
  const card = (status: string) => ({ kind: 'approval', id: status, requestId: status, request: 'model', title: 't', status, at: 0 }) as Block
  const asking = [card('pending'), user('u1', 'Hi', 1)]
  expect(withoutSettledCards([...['allowed', 'always', 'denied', 'failed', 'replaced'].map(card), ...asking])).toEqual(asking)
  expect(withoutSettledCards(asking)).toBe(asking)
})

describe('splitEntries', () => {
  it('splits turns on an automated wake-up and carries post-turn ships into the wake-up turn', () => {
    const blocks: Block[] = [
      user('u1', 'Sync secrets', 1),
      tool(1),
      assistant('a1', 'Opened #1194.', { final: true, at: 5 }),
      turnEnd('t1', 'a1', 5),
      ship('s1'),
      wake('w1'),
      tool(2),
      assistant('a2', '#1194 merged.', { at: 15 }),
    ]
    const list = splitEntries(blocks, { working: true })
    expect(list.map((e) => e.kind)).toEqual(['user', 'agent', 'wake', 'agent'])
    expect(list[1]?.kind === 'agent' && list[1].blocks.some((b) => b.kind === 'ship')).toBe(false)
    expect(list[3]?.kind === 'agent' && list[3].blocks.some((b) => b.kind === 'ship')).toBe(true)
  })

  it('drops a wake-up that produced no visible turn and returns carried ships to the previous turn', () => {
    const blocks: Block[] = [
      user('u1', 'Sync', 1),
      assistant('a1', 'Done.', { final: true, at: 5 }),
      turnEnd('t1', 'a1', 5),
      ship('s1'),
      wake('w1'),
      assistant('a2', '(pass)', { at: 15 }),
      turnEnd('t2', undefined, 16),
    ]
    const list = splitEntries(blocks)
    expect(list.map((e) => e.kind)).toEqual(['user', 'agent'])
    expect(list[1]?.kind === 'agent' && list[1].blocks.some((b) => b.kind === 'ship')).toBe(true)
  })

  it('keeps a trailing wake-up while the agent is actively working', () => {
    const blocks: Block[] = [user('u1', 'Sync', 1), assistant('a1', 'Done.', { final: true, at: 5 }), turnEnd('t1', 'a1', 5), wake('w1')]
    expect(splitEntries(blocks, { working: true }).map((e) => e.kind)).toEqual(['user', 'agent', 'wake'])
    expect(splitEntries(blocks, { working: false }).map((e) => e.kind)).toEqual(['user', 'agent'])
  })

  it('defers a mid-turn wake-up until the active turn ends', () => {
    const blocks: Block[] = [
      user('u1', 'Sync', 1),
      tool(1),
      wake('w1'),
      assistant('a1', 'Done.', { final: true, at: 5 }),
      turnEnd('t1', 'a1', 5),
      tool(2),
      assistant('a2', 'Follow-up.', { final: true, at: 20 }),
      turnEnd('t2', 'a2', 20),
    ]
    const list = splitEntries(blocks)
    expect(list.map((e) => e.kind)).toEqual(['user', 'agent', 'wake', 'agent'])
  })

  it('carries a ship across back-to-back wake notices when only the last starts a turn', () => {
    const blocks: Block[] = [
      user('u1', 'Sync', 1),
      assistant('a1', 'Done.', { final: true, at: 5 }),
      turnEnd('t1', 'a1', 5),
      ship('s1'),
      wake('w1'),
      wake('w2'),
      tool(2),
      assistant('a2', 'Merged.', { final: true, at: 20 }),
      turnEnd('t2', 'a2', 20),
    ]
    const list = splitEntries(blocks)
    expect(list.map((e) => e.kind)).toEqual(['user', 'agent', 'wake', 'agent'])
    expect(list[2]?.kind === 'wake' && list[2].block.id).toBe('w2')
    expect(list[3]?.kind === 'agent' && list[3].blocks.some((b) => b.kind === 'ship')).toBe(true)
  })
})
