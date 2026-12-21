import { describe, expect, it } from 'vite-plus/test'
import { lastOpenKey, parseLastOpen, restoreSearch } from './lastOpen'

const dork = (id: string) => ({ id, mode: 'nerd' as const, parentId: null })
const worker = (id: string, parentId?: string) => ({ id, mode: 'code' as const, parentId: parentId ?? null })
const chats = [dork('d1'), dork('d2'), worker('w1', 'd1'), worker('mine')]

describe('reopening what was open last', () => {
  it('reopens the chat that was open last when it is still live', () => {
    expect(restoreSearch({ chat: 'w1' }, chats)).toEqual({ dork: 'w1' })
    expect(restoreSearch({ chat: 'd2' }, chats)).toEqual({ dork: 'd2' })
    expect(restoreSearch({ chat: 'mine' }, chats)).toEqual({ dork: 'mine' })
  })

  it('falls back to legacy dork field if chat is absent', () => {
    expect(restoreSearch({ dork: 'd1' }, chats)).toEqual({ dork: 'd1' })
  })

  it('falls back quietly to the default page when the chat was deleted, archived or is in another org', () => {
    expect(restoreSearch({ chat: 'archived' }, chats)).toBeUndefined()
    expect(restoreSearch({ dork: 'gone' }, [])).toBeUndefined()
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
