import { describe, expect, it } from 'vite-plus/test'
import { lastOpenKey, parseLastOpen, restoreSearch } from './lastOpen'

const dork = (id: string) => ({ id, mode: 'nerd' as const, parentId: null })
const worker = (id: string, parentId?: string) => ({ id, mode: 'code' as const, parentId: parentId ?? null })
const chats = [dork('d1'), dork('d2'), worker('w1', 'd1'), worker('w2', 'd2'), worker('mine')]

describe('reopening what was open last', () => {
  it('reopens the picked dork on the chat that was open in it', () => {
    expect(restoreSearch({ dork: 'd1', chat: 'w1' }, chats)).toEqual({ dork: 'w1' })
    expect(restoreSearch({ dork: 'd2', chat: 'd2' }, chats)).toEqual({ dork: 'd2' })
  })

  it("reopens the dork's own chat when the open one is gone or under another profile", () => {
    expect(restoreSearch({ dork: 'd1' }, chats)).toEqual({ dork: 'd1' })
    expect(restoreSearch({ dork: 'd1', chat: 'archived' }, chats)).toEqual({ dork: 'd1' })
    expect(restoreSearch({ dork: 'd1', chat: 'w2' }, chats)).toEqual({ dork: 'd1' })
  })

  it('falls back quietly to the default page when the dork was deleted, archived or is in another org', () => {
    // The chats are this org's unarchived ones, so all three read the same: the dork is not among them.
    expect(restoreSearch({ dork: 'gone', chat: 'w1' }, chats)).toBeUndefined()
    expect(restoreSearch({ dork: 'gone' }, [])).toBeUndefined()
    // An id that is a worker, not a dork, is not a profile.
    expect(restoreSearch({ dork: 'w1' }, chats)).toBeUndefined()
  })

  it("keeps the personal profile's own chat, but never opens a dork's chat under it", () => {
    expect(restoreSearch({ chat: 'mine' }, chats)).toEqual({ dork: 'mine' })
    expect(restoreSearch({ chat: 'w1' }, chats)).toBeUndefined()
    expect(restoreSearch({}, chats)).toBeUndefined()
  })

  it('reads back only what it wrote, keyed per account and org', () => {
    expect(parseLastOpen(JSON.stringify({ dork: 'd1', chat: 'w1' }))).toEqual({ dork: 'd1', chat: 'w1' })
    expect(parseLastOpen('d1')).toEqual({})
    expect(parseLastOpen(null)).toEqual({})
    expect(parseLastOpen(JSON.stringify({ dork: 3 }))).toEqual({})
    expect(lastOpenKey('u1', 'o1')).not.toBe(lastOpenKey('u1', 'o2'))
    expect(lastOpenKey('u1', 'o1')).not.toBe(lastOpenKey('u2', 'o1'))
  })
})
