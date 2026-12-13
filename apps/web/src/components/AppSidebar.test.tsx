import { describe, expect, it } from 'vite-plus/test'
import { sidebarScope } from './AppSidebar'
import type { Chat } from './ChatList'

const dork = (id: string): Chat => ({ id, title: id, working: false, mode: 'nerd', parentId: null }) as Chat
const worker = (id: string, parentId?: string): Chat => ({ id, title: id, working: false, mode: 'code', parentId: parentId ?? null }) as Chat
// d1 is the primary: the sidebar lists it first.
const chats = [dork('d1'), dork('d2'), worker('w1', 'd1'), worker('w2', 'd2'), worker('loose')]

describe('the picked ball', () => {
  it('stays on the dork picked last when Builds, Plugins or Settings opens', () => {
    for (const pathname of ['/builds', '/plugins', '/settings/general']) {
      const scope = sidebarScope(chats, [], {}, { pathname, remembered: 'd2' })
      expect(scope.pickedDork).toBe('d2')
      expect(scope.sessions.map((c) => c.id)).toEqual(['w2'])
    }
  })

  it("follows the URL on the dorks page: a dork's worker picks its dork, none picks the one picked last", () => {
    expect(sidebarScope(chats, [], { dork: 'w1' }, { pathname: '/dorks', remembered: 'd2' }).pickedDork).toBe('d1')
    expect(sidebarScope(chats, [], { parent: 'd2' }, { pathname: '/dorks', remembered: 'd1' }).pickedDork).toBe('d2')
    expect(sidebarScope(chats, [], {}, { pathname: '/dorks', remembered: 'd2' }).pickedDork).toBe('d2')
  })

  it('always picks a dork: with nothing remembered (or the old personal profile), the primary', () => {
    expect(sidebarScope(chats, [], {}, { pathname: '/dorks', remembered: undefined }).pickedDork).toBe('d1')
    expect(sidebarScope(chats, [], {}, { pathname: '/plugins', remembered: '' }).pickedDork).toBe('d1')
    expect(sidebarScope(chats, [], {}).pickedDork).toBe('d1')
  })

  it('falls back to the primary when the remembered dork is gone or is a worker', () => {
    expect(sidebarScope(chats, [], {}, { pathname: '/builds', remembered: 'gone' }).pickedDork).toBe('d1')
    expect(sidebarScope(chats, [], {}, { pathname: '/builds', remembered: 'w1' }).pickedDork).toBe('d1')
  })

  it('lists sessions with no dork under the primary, never under another dork', () => {
    expect(sidebarScope(chats, [], { dork: 'd1' }).sessions.map((c) => c.id)).toEqual(['w1', 'loose'])
    expect(sidebarScope(chats, [], { dork: 'd2' }).sessions.map((c) => c.id)).toEqual(['w2'])
  })

  it('with no dork yet (the base dork still on its way), shows the sessions with none', () => {
    const scope = sidebarScope([worker('loose')], [], {}, { pathname: '/dorks' })
    expect(scope.pickedDork).toBeUndefined()
    expect(scope.sessions.map((c) => c.id)).toEqual(['loose'])
  })
})
