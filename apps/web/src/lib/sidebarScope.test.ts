import { describe, expect, it } from 'vite-plus/test'
import { scopeOf, shownScope } from './sidebarScope'

describe('scopeOf', () => {
  it('puts a dork in its own scope, its worker in the dork’s, and the owner’s own worker in No dork', () => {
    expect(scopeOf({ id: 'dove', mode: 'nerd' })).toBe('dove')
    expect(scopeOf({ id: 'w1', mode: 'code', parentId: 'dove' })).toBe('dove')
    expect(scopeOf({ id: 'w2', mode: 'code', parentId: null })).toBe('none')
  })
})

describe('shownScope', () => {
  it('keeps No dork and a live dork the owner picked', () => {
    expect(shownScope('none', ['dove'], 'dove')).toBe('none')
    expect(shownScope('juno', ['dove', 'juno'], 'dove')).toBe('juno')
  })

  it('falls back to the primary, then the first dork, then No dork', () => {
    expect(shownScope(undefined, ['dove', 'juno'], 'juno')).toBe('juno')
    expect(shownScope('gone', ['dove'], undefined)).toBe('dove')
    expect(shownScope(undefined, [], undefined)).toBe('none')
  })
})
