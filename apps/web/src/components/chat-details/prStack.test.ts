import { expect, it } from 'vite-plus/test'
import { stackOf, stackOrder, stackRoot } from './prStack'

const pr = (number: number, headRef: string, baseRef: string, stack?: [number, number], repo = 'acme/app') => ({
  url: `https://github.com/${repo}/pull/${number}`,
  title: `#${number}`,
  repo,
  number,
  headRef,
  baseRef,
  ...(stack ? { stack: stack[0], position: stack[1] } : {}),
})

// Stacks are GitHub's: PRs it lists in one stack go together, bottom first, scoped to the repo; a PR opened by hand on another PR's
// branch is in no stack, and a lone PR has none.
it('groups the PRs GitHub stacks together, bottom first, and never infers a stack from branches', () => {
  const prs = stackOrder([
    pr(1, 'a', 'main', [10, 1]),
    pr(2, 'b', 'main'),
    pr(3, 'c', 'b'), // a hand-made chain on #2's branch: not a stack
    pr(4, 'e', 'd', [10, 3]),
    pr(5, 'd', 'a', [10, 2]),
    pr(6, 'x', 'main', [10, 1], 'acme/other'),
  ])
  expect(prs.map((p) => [p.number, p.depth])).toEqual([
    [1, 0],
    [5, 1],
    [4, 2],
    [2, 0],
    [3, 0],
    [6, 0],
  ])
  expect(stackOf(prs, prs[2].url)?.map((e) => [e.number, e.current, e.parent])).toEqual([
    [1, false, undefined],
    [5, false, prs[0].url],
    [4, true, prs[1].url],
  ])
  expect(stackOf(prs, prs[4].url)).toBeUndefined()
  expect(stackOf(prs, prs[5].url)).toBeUndefined()
  // A stack's PRs share one tab, named for its bottom; a lone PR keeps its own.
  expect([prs[1].url, prs[2].url].map((u) => stackRoot(prs, u))).toEqual([prs[0].url, prs[0].url])
  expect(stackRoot(prs, prs[3].url)).toBeUndefined()
})
