import { expect, it } from 'vite-plus/test'
import type { PullRequestView } from '@dorks/shared'
import { mergeReadiness } from '@dorks/shared'
import { mergeFactsOf, shownStack, stackMerge } from './PullRequestPanel'

const url = (n: number) => `https://github.com/acme/app/pull/${n}`
const member = (number: number, state: 'open' | 'merged' = 'open') => ({ number, url: url(number), title: `#${number}`, state, draft: false, headRef: `b${number}`, baseRef: 'main' })
const view = { number: 3, state: 'open', stack: { number: 9, prs: [member(1), member(2), member(3)] } } as unknown as PullRequestView

it("lists GitHub's whole stack: PRs the session does not follow open on GitHub, its recorded merges win", () => {
  const known = [
    { url: url(1), number: 1, state: 'merged' as const, current: false },
    { url: url(3), number: 3, state: 'open' as const, current: true },
  ]
  const shown = shownStack(view, known)!
  expect(shown.map((p) => [p.number, p.state, p.current, !!p.unfollowed])).toEqual([
    [1, 'merged', false, false],
    [2, 'open', false, true],
    [3, 'open', true, false],
  ])
  // Merging the top takes every open PR below it along.
  expect(stackMerge(shown)).toEqual({ count: 2, whole: true, urls: [url(2), url(3)] })
})

it('a PR in no stack has none, whatever its branches', () => {
  expect(shownStack({ ...view, stack: undefined } as PullRequestView, undefined)).toBeUndefined()
  expect(stackMerge(undefined)).toEqual({ count: 1, whole: false, urls: [] })
})

it('the merge button reads the whole stack below the shown PR: a conflict at the bottom blocks merging the top', () => {
  const clean = { mergeable: true, mergeableState: 'clean' as const, checks: { failed: 0, pending: 0, failing: [] } }
  const top = {
    ...view,
    baseRef: 'b2',
    ...clean,
    draft: false,
    stack: { number: 9, prs: [{ ...member(1), mergeable: false, mergeableState: 'dirty' as const }, { ...member(2), ...clean }, member(3)] },
  } as unknown as PullRequestView
  const facts = mergeFactsOf(top, shownStack(top))
  expect(facts.map((f) => [f.number, f.mergeable])).toEqual([
    [1, false],
    [2, true],
    [3, true],
  ])
  expect(mergeReadiness(facts)).toMatchObject({ state: 'blocked', canMerge: false, blockers: [{ pr: 1, label: '#1 has a conflict with main' }] })
  // From the middle of the stack only the PRs up to it count, and a merge the session recorded takes the bottom out of the way.
  const middle = { ...top, number: 2 } as PullRequestView
  expect(mergeFactsOf(middle, shownStack(middle)).map((f) => f.number)).toEqual([1, 2])
  const known = [{ url: url(1), number: 1, state: 'merged' as const, current: false }]
  expect(mergeReadiness(mergeFactsOf(top, shownStack(top, known))).state).toBe('ready')
  // A PR in no stack is judged alone.
  expect(mergeFactsOf({ ...top, stack: undefined } as PullRequestView).map((f) => f.number)).toEqual([3])
})
