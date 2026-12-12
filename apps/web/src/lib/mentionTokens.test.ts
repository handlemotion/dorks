import { describe, expect, it } from 'vite-plus/test'
import type { Dork } from '@dorks/client'
import { crewPeople, mentionRanges, mentionTitle, showMentions, storeMentions } from './mentionTokens'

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
