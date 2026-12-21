import { describe, expect, it } from 'vite-plus/test'
import { sidebarScope } from './AppSidebar'
import type { Chat } from './ChatList'

const orchestrator = (id: string): Chat => ({ id, title: id, working: false, mode: 'nerd', parentId: null }) as Chat
const worker = (id: string, parentId?: string): Chat => ({ id, title: id, working: false, mode: 'code', parentId: parentId ?? null }) as Chat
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
