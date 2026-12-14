import { describe, expect, it } from 'vite-plus/test'
import { peopleItems, referenceItems, triggerAt } from './ComposerMenu'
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
const all = (q: string) => [...peopleItems(people, q), ...referenceItems(prs, repos, q, 'acme/web')]
const rows = (q: string) => all(q).map((i) => `${i.group}: ${i.name}`)

describe('the @ menu across sections', () => {
  it('lists dorks, workers, pull requests, then repositories', () => {
    expect(rows('')).toEqual([
      'Dorks: Dove',
      'Workers: Fix login',
      'Pull requests: #1234',
      'Pull requests: #77',
      'Repos: acme/web',
      'Repos: acme/api',
    ])
  })

  it('filters every section with one query: a name, a PR title word or branch, a repository', () => {
    expect(rows('login')).toEqual(['Workers: Fix login', 'Pull requests: #1234'])
    expect(rows('fix-log')).toEqual(['Pull requests: #1234'])
    expect(rows('api')).toEqual(['Pull requests: #77', 'Repos: acme/api'])
    expect(rows('hello')).toEqual(['Repos: octocat/hello-world'])
  })

  it('finds a PR by its number, with or without #', () => {
    expect(rows('#12')).toEqual(['Pull requests: #12', 'Pull requests: #1234', 'Pull requests: #1200'])
    expect(rows('1234')).toEqual(['Pull requests: #1234'])
  })

  it('offers a pasted PR address that is not listed, as a mention of owner/name#number', () => {
    const pasted = referenceItems(prs, repos, 'https://github.com/other/thing/pull/9/files', 'acme/web')
    expect(pasted[0]).toMatchObject({
      group: 'Pull requests',
      name: '#9',
      insert: '@other/thing#9',
      target: { title: 'other/thing#9', url: 'https://github.com/other/thing/pull/9' },
    })
    // A listed one is not offered twice.
    expect(referenceItems(prs, repos, 'https://github.com/acme/web/pull/1234', 'acme/web').filter((i) => i.group === 'Pull requests')).toHaveLength(1)
  })

  it('keeps each section to a few rows', () => {
    const many = Array.from({ length: 10 }, (_, n) => prTarget('acme/web', n + 1, { state: 'open' as const }))
    expect(referenceItems(many, [], '', 'acme/web')).toHaveLength(2)
    expect(referenceItems(many, [], 'acme', 'acme/web')).toHaveLength(4)
  })

  it('opens on a pasted address after @', () => {
    expect(triggerAt('see @https://github.com/a/b/pull/1', 34)).toMatchObject({ kind: 'file', query: 'https://github.com/a/b/pull/1' })
  })
})
