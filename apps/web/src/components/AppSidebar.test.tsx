import { describe, expect, it } from 'vite-plus/test'
import { sidebarScope } from './AppSidebar'
import type { Chat } from './ChatList'

const dork = (id: string): Chat => ({ id, title: id, working: false, mode: 'nerd', parentId: null }) as Chat
const worker = (id: string, parentId?: string): Chat => ({ id, title: id, working: false, mode: 'code', parentId: parentId ?? null }) as Chat
const chats = [dork('d1'), dork('d2'), worker('w1', 'd1'), worker('mine')]

describe('the picked ball', () => {
  it('stays on the dork picked last when Builds, Plugins or Settings opens', () => {
    for (const pathname of ['/builds', '/plugins', '/settings/general']) {
      const scope = sidebarScope(chats, [], {}, { pathname, remembered: 'd1' })
      expect(scope.pickedDork).toBe('d1')
      expect(scope.sessions.map((c) => c.id)).toEqual(['w1'])
    }
  })

  it("follows the URL on the dorks page: a dork's worker picks its dork, no search picks the owner's own ball", () => {
    expect(sidebarScope(chats, [], { dork: 'w1' }, { pathname: '/dorks', remembered: 'd2' }).pickedDork).toBe('d1')
    expect(sidebarScope(chats, [], { parent: 'd2' }, { pathname: '/dorks', remembered: 'd1' }).pickedDork).toBe('d2')
    expect(sidebarScope(chats, [], {}, { pathname: '/dorks', remembered: 'd1' }).pickedDork).toBeUndefined()
  })

  it('a reload on another page comes back on the profile picked last; the personal profile is remembered as none', () => {
    // What the sidebar keeps across reloads (`remembered`) is what the dorks page last picked.
    const picked = sidebarScope(chats, [], { dork: 'd2' }, { pathname: '/dorks' }).pickedDork
    expect(picked).toBe('d2')
    expect(sidebarScope(chats, [], {}, { pathname: '/plugins', remembered: picked }).pickedDork).toBe('d2')
    expect(sidebarScope(chats, [], {}, { pathname: '/plugins', remembered: undefined }).sessions.map((c) => c.id)).toEqual(['mine'])
  })

  it("falls back to the owner's ball when the remembered dork is gone", () => {
    expect(sidebarScope(chats, [], {}, { pathname: '/builds', remembered: 'gone' }).pickedDork).toBeUndefined()
    expect(sidebarScope(chats, [], {}, { pathname: '/builds', remembered: 'w1' }).pickedDork).toBeUndefined()
  })
})
