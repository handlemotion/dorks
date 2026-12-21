import type { BuildView } from '@dorks/client'
import { describe, expect, it } from 'vite-plus/test'
import { buildSections, sidebarScope } from './AppSidebar'
import type { Chat } from './ChatList'

const nerd = (id: string): Chat => ({ id, title: id, working: false, mode: 'nerd', parentId: null }) as Chat
const worker = (id: string, parentId?: string, buildId?: string): Chat => ({ id, title: id, working: false, mode: 'code', parentId: parentId ?? null, buildId }) as Chat
const build = (id: string, name: string, ready: boolean): BuildView => ({ id, name, image: ready ? 'img' : null, repos: ready ? [{ repo: 'acme/app' }] : [] }) as unknown as BuildView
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

describe('buildSections', () => {
  it('omits builds that have no open workers', () => {
    const sections = buildSections([build('b1', 'Eevee', false), build('b2', 'API', true)], [])
    expect(sections).toEqual([])
  })

  it('keeps builds that have open workers', () => {
    const sections = buildSections([build('b1', 'Eevee', false), build('b2', 'API', true)], [worker('w1', undefined, 'b1'), worker('w2', undefined, 'b2')])
    expect(sections.map((s) => s.build.name)).toEqual(['API', 'Eevee'])
    expect(sections.find((s) => s.build.id === 'b1')?.list.map((c) => c.id)).toEqual(['w1'])
    expect(sections.find((s) => s.build.id === 'b2')?.list.map((c) => c.id)).toEqual(['w2'])
  })
})
