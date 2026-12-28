import { describe, expect, it } from 'vite-plus/test'
import { offersCommands, peopleItems, prItems, repoItems, triggerAt } from './ComposerMenu'
import { prTarget, type MentionPerson } from '../lib/mentionTokens'

const people: MentionPerson[] = [
  { id: 'dove', title: 'Dove', kind: 'dork', seed: 'dove' },
  { id: 'w1', title: 'Fix login', kind: 'worker', seed: 'w1', detail: 'Dove' },
]
const prs = [
  prTarget('acme/web', 1234, { state: 'open', name: 'Fix the login redirect', branch: 'fix-login' }),
  prTarget('acme/api', 77, { state: 'open', name: 'Invoice totals' }),
  prTarget('acme/web', 1200, { state: 'merged', name: 'Sidebar badges' }),
]
const repos = ['acme/web', 'acme/api', 'octocat/hello-world']
const at = (q: string) => [...peopleItems(people, q), ...repoItems(repos, q)].map((i) => `${i.group}: ${i.name}`)
const hash = (q: string) => prItems(prs, q, 'acme/web').map((i) => i.name)

describe('the @ menu', () => {
  it('lists dorks, workers, then repositories, and no pull requests', () => {
    expect(at('')).toEqual(['Dorks: Dove', 'Workers: Fix login', 'Repos: acme/web', 'Repos: acme/api'])
  })

  it('filters every section with one query', () => {
    expect(at('login')).toEqual(['Workers: Fix login'])
    expect(at('hello')).toEqual(['Repos: octocat/hello-world'])
  })
})

describe('the # menu', () => {
  it('opens on # at the start of a word, and not on a heading', () => {
    expect(triggerAt('see #12', 7)).toEqual({ kind: 'pr', start: 4, query: '12' })
    expect(triggerAt('#', 1)).toMatchObject({ kind: 'pr', query: '' })
    expect(triggerAt('##', 2)).toBeNull()
    expect(triggerAt('acme/web#12', 11)).toBeNull()
  })

  it('finds a PR by its title, branch or repository', () => {
    expect(hash('')).toEqual(['#1234', '#77', '#1200'])
    expect(hash('login')).toEqual(['#1234'])
    expect(hash('fix-log')).toEqual(['#1234'])
    expect(hash('api')).toEqual(['#77'])
    expect(hash('fff')).toEqual([])
  })

  it('finds a PR by its number, the exact one first even when it is not listed', () => {
    expect(hash('12')).toEqual(['#12', '#1234', '#1200'])
    expect(hash('1234')).toEqual(['#1234'])
  })

  it('offers a pasted PR address that is not listed, as a mention of owner/name#number', () => {
    expect(prItems(prs, 'https://github.com/other/thing/pull/9/files', 'acme/web')[0]).toMatchObject({
      group: 'Pull requests',
      name: '#9',
      insert: '@other/thing#9',
      target: { title: 'other/thing#9', url: 'https://github.com/other/thing/pull/9' },
    })
    // A listed one is not offered twice.
    expect(prItems(prs, 'https://github.com/acme/web/pull/1234', 'acme/web')).toHaveLength(1)
  })

  it('keeps to a few rows', () => {
    const many = Array.from({ length: 10 }, (_, n) => prTarget('acme/web', n + 1, { state: 'open' as const }))
    expect(prItems(many, '', 'acme/web')).toHaveLength(6)
  })
})

describe('the / menu', () => {
  it('offers commands and skills for Claude, Codex, Devin and Antigravity', () => {
    for (const provider of ['claude', 'codex', 'devin', 'antigravity']) {
      expect(offersCommands(provider)).toBe(true)
    }
    expect(offersCommands('opencode')).toBe(false)
    expect(offersCommands('pi')).toBe(false)
  })
})
