import type { BuildView } from '@dorks/client'
import { describe, expect, it } from 'vite-plus/test'
import { buildSections, sidebarScope } from './AppSidebar'
import type { Chat } from './ChatList'

const orchestrator = (id: string): Chat => ({ id, title: id, working: false, mode: 'nerd', parentId: null }) as Chat
const worker = (id: string, parentId?: string, buildId?: string): Chat => ({ id, title: id, working: false, mode: 'code', parentId: parentId ?? null, buildId }) as Chat
const build = (id: string, name: string, ready: boolean): BuildView => ({ id, name, image: ready ? 'img' : null, repos: ready ? [{ repo: 'acme/app' }] : [] }) as unknown as BuildView
const chats = [orchestrator('d1'), orchestrator('d2'), worker('w1', 'd1'), worker('w2', 'd2'), worker('loose'), worker('orphan', 'gone')]

describe('sidebarScope', () => {
  it('lists orchestrators separately and nests their active workers under them', () => {
    const scope = sidebarScope(chats, {})
    expect(scope.orchestrators.map((c) => c.id)).toEqual(['d1', 'd2'])
    expect(scope.workersByOrchestrator.get('d1')?.map((c) => c.id)).toEqual(['w1'])
    expect(scope.workersByOrchestrator.get('d2')?.map((c) => c.id)).toEqual(['w2'])
  })

  it('places standalone workers and workers whose orchestrator is gone in top-level sessions', () => {
    const scope = sidebarScope(chats, {})
    expect(scope.sessions.map((c) => c.id)).toEqual(['loose', 'orphan'])
  })

  it('tracks the selected chat from the URL search param', () => {
    const scope = sidebarScope(chats, { dork: 'w1' })
    expect(scope.selected).toBe('w1')
    expect(scope.open?.id).toBe('w1')
  })
})

describe('buildSections', () => {
  it('omits unconfigured builds that have no workers', () => {
    const sections = buildSections([build('b1', 'Eevee', false), build('b2', 'API', true)], [])
    expect(sections.map((s) => s.build.name)).toEqual(['API'])
  })

  it('keeps an unconfigured build when it still has active workers', () => {
    const sections = buildSections([build('b1', 'Eevee', false)], [worker('w1', undefined, 'b1')])
    expect(sections.map((s) => s.build.name)).toEqual(['Eevee'])
    expect(sections[0]?.list.map((c) => c.id)).toEqual(['w1'])
  })
})
