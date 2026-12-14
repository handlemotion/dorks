import type { Dork } from '@dorks/client'
import { chatMention, githubMention, isRepoName, parseReference, splitMentions } from '@dorks/shared'
import { faceSeedOf } from './faceSeed'
import { isDork } from './screenKind'

// Mentions in the composer (docs/architecture.md, "Mentions"). The draft keeps each mention as `@[title](dork:id)` (@dorks/shared
// chatMention), which is what the agent and the transcript read. The box shows it as `@title`, drawn as a chip, so the caret never
// walks through the id. Typing a mention's name out in full (`@Dove`) mentions it too. A pull request or repository is a mention too:
// the box shows `@owner/name#1234` or `@owner/name`, the draft keeps its GitHub address with it (@dorks/shared prMention, repoMention).

/**
 * What a draft can mention: a chat by its id, or a pull request or repository by its GitHub address (`url`, which is its id too), and
 * the title the box shows after the @.
 */
export type MentionTarget = { id: string; title: string; url?: string }
/** A pull request the `@` menu offers: one the crew's workers opened or follow. `name` is its own title, `branch` its worker's. */
export type MentionPr = MentionTarget & { url: string; repo: string; number: number; state?: 'open' | 'merged' | 'closed'; name?: string; branch?: string }
/** A worker or dork the `@` menu offers: its face and, for a worker, the dork it works for (else its repository). */
export type MentionPerson = MentionTarget & { kind: 'dork' | 'worker'; seed: string; detail?: string }
/** Where a mention sits in the shown text: `@` at `start`, the title's last character just before `end`. */
export type MentionRange = { start: number; end: number; target: MentionTarget }

/** A title as a mention keeps it (chatMention swaps brackets and line breaks), so the shown text and the draft agree. */
export const mentionTitle = (title: string) => chatMention('x', title).slice(2, -'](dork:x)'.length)

/** The text as the box shows it, each `@[title](dork:id)` as `@title`, and the chats those name. */
export function showMentions(text: string): { shown: string; targets: MentionTarget[] } {
  let shown = ''
  const targets: MentionTarget[] = []
  for (const part of splitMentions(text)) {
    if ('text' in part) shown += part.text
    else {
      shown += `@${part.title}`
      targets.push('url' in part ? { id: part.url, title: part.title, url: part.url } : { id: part.id, title: part.title })
    }
  }
  return { shown, targets }
}

const WORD = /[\p{L}\p{N}_-]/u

/**
 * The mentions in shown text: `@` at the start, after a space or an opening bracket, then one of `targets`' titles exactly, with no
 * letter or digit straight after it. The longest title wins (`@Fix login` over `@Fix`); of two with one title, the first listed.
 */
export function mentionRanges(shown: string, targets: readonly MentionTarget[]): MentionRange[] {
  const seen = new Set<string>()
  const titles = targets.filter((t) => t.title && !seen.has(t.title) && seen.add(t.title)).toSorted((a, b) => b.title.length - a.title.length)
  const out: MentionRange[] = []
  let at = shown.indexOf('@')
  while (at !== -1) {
    const hit = at === 0 || /[\s([]/.test(shown[at - 1]!) ? titles.find((t) => shown.startsWith(t.title, at + 1) && !WORD.test(shown[at + 1 + t.title.length] ?? '')) : undefined
    if (hit) {
      const end = at + 1 + hit.title.length
      out.push({ start: at, end, target: hit })
      at = shown.indexOf('@', end)
    } else at = shown.indexOf('@', at + 1)
  }
  return out
}

/** Whom "Send to <name>" sends to: the first worker or dork the draft mentions. A pull request or repository is never one. */
export const sendToTarget = (ranges: readonly MentionRange[]): MentionTarget | undefined => ranges.find((r) => !r.target.url)?.target

/** The draft for shown text: each mention written as `@[title](dork:id)`, a pull request's or repository's as `@[title](url)`. */
export function storeMentions(shown: string, targets: readonly MentionTarget[]): string {
  let out = ''
  let at = 0
  for (const r of mentionRanges(shown, targets)) {
    out += shown.slice(at, r.start) + (r.target.url ? githubMention(r.target.title, r.target.url) : chatMention(r.target.id, r.target.title))
    at = r.end
  }
  return out + shown.slice(at)
}

const byActivity = (a: Dork, b: Dork) => (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0)

/**
 * Who a chat's `@` menu offers, newest activity first: every dork, then the workers of its crew (the dork's own, or a worker's
 * siblings), then the other cloud workers on its build (`buildId`; none while it is unknown). Never the chat itself or an archived one.
 */
export function crewPeople(all: readonly Dork[], selfId: string | undefined, buildId: string | null | undefined): MentionPerson[] {
  const self = selfId ? all.find((d) => d.id === selfId) : undefined
  const crew = self ? (isDork(self) ? self.id : (self.parentId ?? undefined)) : undefined
  const live = all.filter((d) => !d.archived && d.id !== selfId).toSorted(byActivity)
  const inCrew = (d: Dork) => !!crew && d.parentId === crew
  const onBuild = (d: Dork) => buildId !== undefined && d.location !== 'local' && (d.buildId ?? null) === buildId
  const workers = live.filter((d) => !isDork(d) && (inCrew(d) || onBuild(d))).toSorted((a, b) => Number(inCrew(b)) - Number(inCrew(a)))
  // A worker says whose it is, so two workers with one task under different dorks read apart.
  const detailOf = (d: Dork) => all.find((p) => p.id === d.parentId)?.title ?? d.repo?.split('/').pop()
  const person = (d: Dork, kind: MentionPerson['kind']): MentionPerson => {
    const detail = kind === 'worker' ? detailOf(d) : undefined
    return { id: d.id, title: mentionTitle(d.title), kind, seed: faceSeedOf(d), ...(detail ? { detail } : {}) }
  }
  return [...live.filter(isDork).map((d) => person(d, 'dork')), ...workers.map((d) => person(d, 'worker'))]
}

/** A pull request as a mention: `owner/name#1234` in the box, its address in the draft. */
export const prTarget = (repo: string, number: number, more: Partial<MentionPr> = {}): MentionPr => {
  const url = `https://github.com/${repo}/pull/${number}`
  return { id: url, url, title: `${repo}#${number}`, repo, number, ...more }
}
/** A repository as a mention: `owner/name` in the box, its address in the draft. */
export const repoTarget = (repo: string): MentionTarget => ({ id: `https://github.com/${repo}`, title: repo, url: `https://github.com/${repo}` })

/** The crew a chat belongs to: a dork and its workers (for a worker, its dork, itself and its siblings; a lone worker, itself). */
function crewOf(all: readonly Dork[], selfId: string | undefined): Dork[] {
  const self = selfId ? all.find((d) => d.id === selfId) : undefined
  if (!self) return []
  const lead = isDork(self) ? self.id : self.parentId
  if (!lead) return [self]
  return all.filter((d) => d.id === lead || d.parentId === lead)
}

/**
 * The pull requests a chat's `@` menu offers: those its crew's workers opened or follow, open ones first, then merged ones, each kind
 * newest first (by its worker's last activity, then the newer of one worker's). Closed ones are left out; typing a number reaches any.
 */
export function crewPrs(all: readonly Dork[], selfId: string | undefined): MentionPr[] {
  const seen = new Map<string, MentionPr & { at: number; order: number }>()
  for (const d of crewOf(all, selfId)) {
    const listed = d.prs ?? []
    listed.forEach((p, i) => {
      if (!isRepoName(p.repo) || seen.has(p.url)) return
      // A worker's branch is its PR's head, for the newest one it opened (prUrl).
      const branch = p.url === d.prUrl ? d.branch : undefined
      const at = d.lastActivityAt ?? 0
      seen.set(p.url, { ...prTarget(p.repo, p.number, { state: p.state, ...(p.title ? { name: p.title } : {}), ...(branch ? { branch } : {}) }), at, order: i })
    })
  }
  const rank = (p: { state?: string }) => (p.state === 'open' ? 0 : 1)
  return [...seen.values()]
    .filter((p) => p.state !== 'closed')
    .sort((a, b) => rank(a) - rank(b) || b.at - a.at || b.order - a.order)
    .map(({ at: _at, order: _order, ...p }) => p)
}

/**
 * The repositories a chat's `@` menu offers: the chat's own, its crew's, those its builds clone, then the rest the GitHub connection
 * lists. Each once, in that order.
 */
export function orgRepos(all: readonly Dork[], selfId: string | undefined, builds: readonly { repos: readonly { repo: string }[] }[] = [], connected: readonly string[] = []): string[] {
  const self = selfId ? all.find((d) => d.id === selfId) : undefined
  const crew = crewOf(all, selfId)
  const out = new Map<string, string>()
  for (const r of [self?.repo, ...crew.map((d) => d.repo), ...builds.flatMap((b) => b.repos.map((x) => x.repo)), ...connected]) {
    if (r && isRepoName(r) && !out.has(r.toLowerCase())) out.set(r.toLowerCase(), r)
  }
  return [...out.values()]
}

const PR_REF = /^(?:([A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\/[A-Za-z0-9._-]+))?#?(\d{1,9})$/

/**
 * A pull request the typed text names, for when the menu does not list it: a pasted GitHub PR address, `owner/name#1234`, or a bare
 * `1234` / `#1234` in `home` (the chat's repository). Undefined for anything else, and for a number with no home to put it in.
 */
export function typedPr(query: string, home: string | undefined): MentionPr | undefined {
  const q = query.trim()
  const ref = /^https?:\/\//i.test(q) ? parseReference(q) : undefined
  if (ref?.kind === 'github' && ref.type === 'pull') return prTarget(`${ref.owner}/${ref.repo}`, ref.number)
  const m = PR_REF.exec(q)
  if (!m) return undefined
  const repo = m[1] ?? home
  // A bare number with no # might be anything (a year, a count): only in a chat that has a repository.
  return repo && isRepoName(repo) ? prTarget(repo, Number(m[2])) : undefined
}
