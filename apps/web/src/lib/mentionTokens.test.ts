import { describe, expect, it } from 'vite-plus/test'
import type { Dork } from '@dorks/client'
import { crewPeople, crewPrs, mentionRanges, mentionTitle, orgRepos, prTarget, repoTarget, sendToTarget, showMentions, storeMentions, typedPr } from './mentionTokens'

const dove = { id: 'dove', title: 'Dove' }
const fix = { id: 'w1', title: 'Fix login' }
const fixAll = { id: 'w2', title: 'Fix' }

describe('mentions in the box', () => {
  it('shows a stored mention as @title and writes it back with its id', () => {
    const text = 'ask @[Fix login](dork:w1) then @[Dove](dork:dove).'
    const { shown, targets } = showMentions(text)
    expect(shown).toBe('ask @Fix login then @Dove.')
    expect(storeMentions(shown, targets)).toBe(text)
  })

  it('finds a mention typed out in full, the longest name first, and not inside a longer word', () => {
    const shown = '@Fix login and @Fix, but not @Dovetail or me@Dove'
    expect(mentionRanges(shown, [fixAll, dove, fix]).map((r) => [r.start, r.end, r.target.id])).toEqual([
      [0, 10, 'w1'],
      [15, 19, 'w2'],
    ])
  })

  it('drops the id once the name is edited away', () => {
    expect(storeMentions('@Fix logi', [fix])).toBe('@Fix logi')
    expect(storeMentions('(@Dove)', [dove])).toBe('(@[Dove](dork:dove))')
  })

  it('keeps a title as the stored mention writes it', () => {
    expect(mentionTitle('a [b]\nc')).toBe('a (b) c')
  })
})

const d = (over: Partial<Dork>): Dork => ({ id: 'x', title: 'x', repo: '', branch: '', provider: 'claude', state: 'idle', archived: false, lastActivityAt: 0, createdAt: 0, ...over }) as Dork

describe('crewPeople', () => {
  const all = [
    d({ id: 'dove', title: 'Dove', mode: 'nerd', lastActivityAt: 1 }),
    d({ id: 'juno', title: 'Juno', mode: 'nerd', lastActivityAt: 2 }),
    d({ id: 'w1', title: 'Fix login', parentId: 'dove', repo: 'acme/web', lastActivityAt: 3 }),
    d({ id: 'w2', title: 'Invoices', parentId: 'dove', repo: 'acme/api', lastActivityAt: 4 }),
    d({ id: 'w3', title: 'Elsewhere', parentId: 'juno', buildId: 'b1', lastActivityAt: 5 }),
    d({ id: 'w4', title: 'Gone', parentId: 'dove', archived: true }),
  ]

  it("offers every dork, then the worker's crew, never itself", () => {
    expect(crewPeople(all, 'w1', undefined).map((p) => [p.id, p.kind])).toEqual([
      ['juno', 'dork'],
      ['dove', 'dork'],
      ['w2', 'worker'],
    ])
  })

  it("offers a dork its own workers first, then the build's", () => {
    expect(crewPeople(all, 'dove', 'b1').map((p) => p.id)).toEqual(['juno', 'w2', 'w1', 'w3'])
    expect(crewPeople(all, 'dove', 'b1').find((p) => p.id === 'w2')?.detail).toBe('Dove')
    expect(crewPeople([...all, d({ id: 'w5', title: 'Solo', repo: 'acme/site' })], 'dove', null).find((p) => p.id === 'w5')?.detail).toBe('site')
  })
})

describe('pull request and repository mentions', () => {
  const pr = prTarget('acme/web', 1234)
  const repo = repoTarget('acme/api')

  it('stores a PR as owner/name#number with its address and a repository as owner/name with its address', () => {
    const shown = 'look at @acme/web#1234 in @acme/api please'
    const text = storeMentions(shown, [pr, repo])
    expect(text).toBe('look at @[acme/web#1234](https://github.com/acme/web/pull/1234) in @[acme/api](https://github.com/acme/api) please')
    // And reads back as the box shows it, its targets kept.
    expect(showMentions(text)).toEqual({ shown, targets: [{ id: pr.url, title: 'acme/web#1234', url: pr.url }, repo] })
  })

  it('sends to the worker or dork mentioned, never to a PR or repository', () => {
    const fix = { id: 'w1', title: 'Fix login' }
    expect(sendToTarget(mentionRanges('@acme/web#1234 and @acme/api', [pr, repo]))).toBeUndefined()
    expect(sendToTarget(mentionRanges('@acme/web#1234 then @Fix login', [pr, fix]))).toEqual(fix)
  })

  it('reads a typed PR: a pasted address, owner/name#n, or #n in the chat repository', () => {
    expect(typedPr('https://github.com/o/r/pull/5', undefined)?.title).toBe('o/r#5')
    expect(typedPr('o/r#5', 'acme/web')?.url).toBe('https://github.com/o/r/pull/5')
    expect(typedPr('#5', 'acme/web')?.title).toBe('acme/web#5')
    expect(typedPr('5', undefined)).toBeUndefined()
    expect(typedPr('Dove', 'acme/web')).toBeUndefined()
  })

  it("offers the crew's PRs, open ones first, no closed ones, and the org's repositories once each", () => {
    const all = [
      d({ id: 'dove', title: 'Dove', mode: 'nerd', lastActivityAt: 1 }),
      d({ id: 'w1', parentId: 'dove', repo: 'acme/web', lastActivityAt: 3, prs: [{ repo: 'acme/web', number: 1, url: 'https://github.com/acme/web/pull/1', state: 'merged' }] }),
      d({
        id: 'w2',
        parentId: 'dove',
        repo: 'acme/api',
        lastActivityAt: 2,
        prs: [
          { repo: 'acme/api', number: 2, url: 'https://github.com/acme/api/pull/2', state: 'open', title: 'Totals' },
          { repo: 'acme/api', number: 3, url: 'https://github.com/acme/api/pull/3', state: 'closed' },
        ],
      }),
      d({ id: 'other', repo: 'else/where', prs: [{ repo: 'else/where', number: 9, url: 'https://github.com/else/where/pull/9', state: 'open' }] }),
    ]
    expect(crewPrs(all, 'dove').map((p) => [p.title, p.state])).toEqual([
      ['acme/api#2', 'open'],
      ['acme/web#1', 'merged'],
    ])
    expect(orgRepos(all, 'w1', [{ repos: [{ repo: 'acme/site' }, { repo: 'ACME/web' }] }], ['acme/api', 'z/z'])).toEqual(['acme/web', 'acme/api', 'acme/site', 'z/z'])
  })
})
