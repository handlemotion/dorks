import { describe, expect, it } from 'vite-plus/test'
import { profileForKey, splitProfiles } from './ProfileBar'

const profiles = (n: number) => Array.from({ length: n }, (_, i) => `d${i + 1}`)
const key = (digit: number, mods: Partial<Record<'ctrlKey' | 'altKey' | 'metaKey' | 'shiftKey', boolean>>) => ({
  code: `Digit${digit}`,
  ctrlKey: false,
  altKey: false,
  metaKey: false,
  shiftKey: false,
  ...mods,
})

describe('the profile bar', () => {
  it('shows every profile up to seven, with no overflow', () => {
    expect(splitProfiles(profiles(7), 'd3')).toEqual({ shown: profiles(7), hidden: [] })
  })

  it('past seven keeps six in the bar and the rest in the overflow menu', () => {
    const { shown, hidden } = splitProfiles(profiles(11), 'd1')
    expect(shown).toEqual(['d1', 'd2', 'd3', 'd4', 'd5', 'd6'])
    expect(hidden).toEqual(['d7', 'd8', 'd9', 'd10', 'd11'])
  })

  it('keeps the picked profile in the bar when it would overflow', () => {
    const { shown, hidden } = splitProfiles(profiles(11), 'd10')
    expect(shown).toEqual(['d1', 'd2', 'd3', 'd4', 'd5', 'd10'])
    expect(hidden).toEqual(['d6', 'd7', 'd8', 'd9', 'd11'])
  })

  it('switches with ⌃1–⌃9 on a Mac and Alt 1–9 elsewhere, the primary dork first', () => {
    const all = profiles(3)
    expect(profileForKey(all, key(1, { ctrlKey: true }), true)).toBe('d1')
    expect(profileForKey(all, key(3, { ctrlKey: true }), true)).toBe('d3')
    expect(profileForKey(all, key(2, { altKey: true }), false)).toBe('d2')
    // Not ours: ⌘2 (the browser's tabs), Ctrl 2 off a Mac, a profile that does not exist.
    expect(profileForKey(all, key(2, { metaKey: true }), true)).toBeUndefined()
    expect(profileForKey(all, key(2, { ctrlKey: true }), false)).toBeUndefined()
    expect(profileForKey(all, key(9, { ctrlKey: true }), true)).toBeUndefined()
  })
})
