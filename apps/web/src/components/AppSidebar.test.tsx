import { describe, expect, it } from 'vite-plus/test'
import { repoSections, sidebarScope } from './AppSidebar'
import type { Chat } from './ChatList'

const nerd = (id: string): Chat => ({ id, title: id, working: false, mode: 'nerd', parentId: null }) as Chat
const worker = (id: string, parentId?: string): Chat => ({ id, title: id, working: false, mode: 'code', parentId: parentId ?? null }) as Chat
const chats = [nerd('d1'), nerd('d2'), worker('w1', 'd1'), worker('w2', 'd2'), worker('loose'), worker('orphan', 'gone')]

describe('sidebarScope', () => {
  it('lists nerds separately and keeps their workers out of the sidebar', () => {
    const scope = sidebarScope(chats, {})
    expect(scope.nerds.map((c) => c.id)).toEqual(['d1', 'd2'])
    expect(scope.sessions.map((c) => c.id)).toEqual(['loose', 'orphan'])
  })

  it('tracks the selected chat from the URL search param', () => {
    const scope = sidebarScope(chats, { dork: 'w1' })
    expect(scope.selected).toBe('w1')
    expect(scope.open?.id).toBe('w1')
  })
})

describe('repoSections', () => {
  const on = (id: string, repo?: string, more: Partial<Chat> = {}): Chat => ({ ...worker(id), repo, ...more })

  it('keeps one group per repository whatever build or place its workers run on, Other last', () => {
    const sections = repoSections([on('none'), on('cloud', 'acme/web', { buildId: 'b1', location: 'cloud' }), on('here', 'acme/web', { location: 'local' }), on('api', 'acme/api')])
    expect(sections.map((s) => [s.label, s.list.map((c) => c.id)])).toEqual([
      ['api', ['api']],
      ['web', ['cloud', 'here']],
      ['Other', ['none']],
    ])
  })

  it('names the owner when two repositories share a name', () => {
    expect(repoSections([on('a', 'acme/web'), on('b', 'octo/web')]).map((s) => s.label)).toEqual(['acme/web', 'octo/web'])
  })
})
