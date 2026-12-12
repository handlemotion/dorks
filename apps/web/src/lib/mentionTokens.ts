import type { Dork } from '@dorks/client'
import { chatMention, splitChatMentions } from '@dorks/shared'
import { faceSeedOf } from './faceSeed'
import { isDork } from './screenKind'

// Mentions in the composer (docs/architecture.md, "Mentions"). The draft keeps each mention as `@[title](dork:id)` (@dorks/shared
// chatMention), which is what the agent and the transcript read. The box shows it as `@title`, drawn as a chip, so the caret never
// walks through the id. Typing a mention's name out in full (`@Dove`) mentions it too.

/** A chat a draft can mention: its id and the title the box shows after the @. */
export type MentionTarget = { id: string; title: string }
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
  for (const part of splitChatMentions(text)) {
    if ('text' in part) shown += part.text
    else {
      shown += `@${part.title}`
      targets.push({ id: part.id, title: part.title })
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

/** The draft for shown text: each mention written as `@[title](dork:id)`. */
export function storeMentions(shown: string, targets: readonly MentionTarget[]): string {
  let out = ''
  let at = 0
  for (const r of mentionRanges(shown, targets)) {
    out += shown.slice(at, r.start) + chatMention(r.target.id, r.target.title)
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
