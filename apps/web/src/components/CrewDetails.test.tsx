import { describe, expect, it } from 'vite-plus/test'
import { crewPrs } from './CrewDetails'

type Crew = Parameters<typeof crewPrs>[0]
const session = (id: string, extra: Record<string, unknown>) => ({ id, title: `Worker ${id}`, ...extra }) as unknown as Crew[number]

describe("a dork's Pull requests", () => {
  it("lists each PR once, owned by the session that lists it first, and falls back to a session's headline", () => {
    const pr = { repo: 'acme/web', number: 7, url: 'https://github.com/acme/web/pull/7', title: 'Invoices table', state: 'open' }
    const crew = [session('w1', { prs: [pr] }), session('w2', { prs: [pr] }), session('w3', { prUrl: 'https://github.com/acme/api/pull/3', prState: 'merged' })]
    const { prs, ownerOf } = crewPrs(crew)
    expect(prs.map((p) => [p.repo, p.number, p.state])).toEqual([
      ['acme/api', 3, 'merged'],
      ['acme/web', 7, 'open'],
    ])
    expect(ownerOf(pr.url)?.id).toBe('w1')
    expect(prs[0].title).toBe('Worker w3')
  })
})
