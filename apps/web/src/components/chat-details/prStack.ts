import type { PrStackEntry } from '../PullRequestPanel'
import { sum } from '../PullRequestPanel'
import type { PrStatusState } from '../PrStatus'
import type { ChatDetailsData } from './types'

/**
 * One of the session's pull requests. `stack` and `position`: the GitHub stack it is in (`gh stack`) and its place there (1: the
 * bottom), as GitHub has it; a PR opened by hand on another PR's branch is in none. `depth`: how far up its stack it sits among the
 * session's PRs (0: the lowest, or in no stack). `parent`: the session's PR below it in its stack.
 */
export type IndexPr = {
  url: string
  title: string
  repo?: string
  number?: number
  additions?: number
  deletions?: number
  state?: PrStatusState
  draft?: boolean
  headRef?: string
  baseRef?: string
  stack?: number
  position?: number
  depth: number
  parent?: string
}

/**
 * The session's pull requests: its subscriptions (merged and closed ones too) and its headline PR, the headline's live read
 * filling in what the subscription lacks. Ordered as stacks read: a stack's PRs together from the bottom up, where its lowest PR
 * falls by number.
 */
export function sessionPrs(data: ChatDetailsData): IndexPr[] {
  const byUrl = new Map<string, Omit<IndexPr, 'depth'>>()
  for (const s of data.subscriptions ?? []) {
    byUrl.set(s.url, {
      url: s.url,
      title: s.title ?? `Pull request #${s.number}`,
      repo: s.repo,
      number: s.number,
      state: s.state,
      headRef: s.headRef,
      baseRef: s.baseRef,
      stack: s.stack?.number,
      position: s.stack?.position,
    })
  }
  if (data.pr) byUrl.set(data.pr.url, headlinePr(data, data.pr, byUrl.get(data.pr.url)))
  return stackOrder([...byUrl.values()].sort((a, b) => (a.number ?? 0) - (b.number ?? 0)))
}

/** The headline PR: its live read when there is one, else what its subscription and the stored link know. */
function headlinePr(data: ChatDetailsData, pr: NonNullable<ChatDetailsData['pr']>, known: Omit<IndexPr, 'depth'> | undefined): Omit<IndexPr, 'depth'> {
  const view = data.pullRequest?.view
  if (view && view.url === pr.url) {
    const { title, repo, number, state, draft, headRef, baseRef, additions, deletions } = view
    const at = view.stack ? view.stack.prs.findIndex((p) => p.number === number) + 1 : 0
    return { url: pr.url, title, repo, number, state, draft, headRef, baseRef, additions, deletions, ...(view.stack && at ? { stack: view.stack.number, position: at } : {}) }
  }
  const changes = data.changes ?? []
  return {
    ...known,
    url: pr.url,
    title: known?.title ?? 'Pull request',
    repo: known?.repo ?? repoOf(pr.url),
    number: known?.number ?? pr.number,
    state: pr.state ?? known?.state,
    additions: sum(changes, 'additions'),
    deletions: sum(changes, 'deletions'),
  }
}

/**
 * The PRs with each GitHub stack's together, from its bottom up, where its lowest PR falls in the list; each stacked PR's depth is its
 * place among the session's PRs of that stack and its parent the one below it. Stacks are GitHub's only: branch names never make one.
 */
export function stackOrder(all: Omit<IndexPr, 'depth'>[]): IndexPr[] {
  const key = (p: Omit<IndexPr, 'depth'>) => (p.stack ? `${p.repo ?? ''}#${p.stack}` : undefined)
  const out: IndexPr[] = []
  const placed = new Set<string>()
  for (const p of all) {
    if (placed.has(p.url)) continue
    const k = key(p)
    const group = k ? all.filter((o) => key(o) === k).sort((a, b) => (a.position ?? 0) - (b.position ?? 0) || (a.number ?? 0) - (b.number ?? 0)) : [p]
    group.forEach((g, i) => {
      placed.add(g.url)
      out.push({ ...g, depth: i, parent: i ? group[i - 1].url : undefined })
    })
  }
  return out
}

/** The stack a PR belongs to, its bottom first (the session's PRs of it); undefined when it stands alone. */
export function stackOf(prs: IndexPr[], url: string): PrStackEntry[] | undefined {
  const at = prs.findIndex((p) => p.url === url)
  if (at < 0) return undefined
  let root = at
  while (prs[root].depth > 0) root--
  let end = root + 1
  while (end < prs.length && prs[end].depth > 0) end++
  if (end - root < 2) return undefined
  return prs.slice(root, end).map((p) => ({ url: p.url, number: p.number, title: p.title, state: p.state, draft: p.draft, parent: p.parent, current: p.url === url }))
}

/** The url of the root of the stack a PR is in, which names the stack's one tab; undefined when the PR stands alone. */
export function stackRoot(prs: IndexPr[], url: string): string | undefined {
  return stackOf(prs, url)?.[0].url
}

/** "owner/name" from a GitHub pull request url. */
function repoOf(url: string) {
  return /github\.com\/([^/]+\/[^/]+)\/pull\//.exec(url)?.[1]
}
