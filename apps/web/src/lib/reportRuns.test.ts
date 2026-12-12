import assert from 'node:assert/strict'
import { test } from 'vite-plus/test'
import { reportRuns, runSummary, shortTitle, type RunReport } from './reportRuns'

type B = (RunReport & { kind: 'crew' }) | { kind: 'said' | 'user' | 'tool'; id: string }
const E2E = { id: 'w1', title: 'Fix E2E failure after theme PR #205' }
const PAGES = { id: 'w2', title: 'Hide Pages module' }
const report = (id: string, peer = E2E, note = false): B => ({ kind: 'crew', id, peer, note })
/** The thread's parts as the ids they hold: a run is a list, anything else shown is its id; a tool call is never shown. */
const parts = (blocks: B[]) =>
  reportRuns(
    blocks,
    (b) => (b.kind === 'crew' ? b : undefined),
    (b) => (b.kind === 'tool' ? undefined : b.id),
  ).map((p) => (p.kind === 'run' ? p.reports.map((r) => r.id) : p.item))

test('one report is a run of one: it stays its own line', () => {
  assert.deepEqual(parts([{ kind: 'said', id: 'a' }, report('r1')]), ['a', ['r1']])
  assert.equal(runSummary([report('r1') as RunReport]).workers.length, 1)
})

test('many reports from one worker are one run, named in full', () => {
  const blocks = [report('r1'), report('r2'), report('r3')]
  assert.deepEqual(parts(blocks), [['r1', 'r2', 'r3']])
  assert.equal(runSummary(blocks as RunReport[]).label, '3 reports from Fix E2E failure after theme PR #205')
})

test("many from several workers are one run, grouped by worker with each worker's newest last", () => {
  const blocks = [report('r1'), report('r2', PAGES), report('r3'), report('r4', PAGES), report('r5')] as RunReport[]
  assert.deepEqual(parts(blocks as B[]), [['r1', 'r2', 'r3', 'r4', 'r5']])
  const s = runSummary(blocks)
  assert.equal(s.label, '5 reports from Fix E2E failure… and Hide Pages module')
  assert.deepEqual(
    s.workers.map((w) => [w.id, w.reports.map((r) => r.id)]),
    [
      ['w1', ['r1', 'r3', 'r5']],
      ['w2', ['r2', 'r4']],
    ],
  )
})

test('two workers are named, the rest counted', () => {
  const blocks = ['a', 'b', 'c', 'd'].map((id) => report(`r${id}`, { id, title: `Worker ${id}` })) as RunReport[]
  assert.equal(runSummary(blocks).label, '4 reports from Worker a, Worker b and 2 more')
})

test('a message from the dork or the user ends the run; unseen work between two reports does not', () => {
  assert.deepEqual(parts([report('r1'), report('r2'), { kind: 'said', id: 'a' }, report('r3'), report('r4', PAGES)]), [['r1', 'r2'], 'a', ['r3', 'r4']])
  assert.deepEqual(parts([report('r1'), { kind: 'user', id: 'u' }, report('r2')]), [['r1'], 'u', ['r2']])
  assert.deepEqual(parts([report('r1'), { kind: 'tool', id: 't' }, report('r2')]), [['r1', 'r2']])
})

test("a worker's note joins the run and is counted as one", () => {
  assert.equal(runSummary([report('r1'), report('n1', E2E, true)] as RunReport[]).label, '2 reports and notes from Fix E2E failure after theme PR #205')
  assert.equal(runSummary([report('n1', E2E, true), report('n2', PAGES, true)] as RunReport[]).label, '2 notes from Fix E2E failure… and Hide Pages module')
})

test('an open question from a worker in the run is said on the line', () => {
  const blocks = [report('r1'), report('r2', PAGES), report('r3')] as RunReport[]
  assert.equal(runSummary(blocks).needsLabel, undefined)
  const one = runSummary(blocks, new Set(['w2']))
  assert.deepEqual([one.needs, one.needsLabel], [1, '1 needs you'])
  assert.equal(runSummary(blocks, new Set(['w1', 'w2', 'other'])).needsLabel, '2 need you')
})

test('a long title is cut at a word', () => {
  assert.equal(shortTitle('Hide Pages module'), 'Hide Pages module')
  assert.equal(shortTitle('Fix E2E failure after theme PR #205'), 'Fix E2E failure…')
})
