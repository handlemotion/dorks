import { describe, expect, it } from 'vite-plus/test'
import { PERSONAL, profileForKey, splitProfiles } from './ProfileBar'

const profiles = (n: number) => [PERSONAL, ...Array.from({ length: n }, (_, i) => `d${i + 1}`)]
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
    expect(splitProfiles(profiles(6), 'd3')).toEqual({ shown: profiles(6), hidden: [] })
  })

  it('past seven keeps six in the bar and the rest in the overflow menu', () => {
    const { shown, hidden } = splitProfiles(profiles(10), PERSONAL)
    expect(shown).toEqual([PERSONAL, 'd1', 'd2', 'd3', 'd4', 'd5'])
    expect(hidden).toEqual(['d6', 'd7', 'd8', 'd9', 'd10'])
  })

  it('keeps the picked profile in the bar when it would overflow', () => {
    const { shown, hidden } = splitProfiles(profiles(10), 'd9')
    expect(shown).toEqual([PERSONAL, 'd1', 'd2', 'd3', 'd4', 'd9'])
    expect(hidden).toEqual(['d5', 'd6', 'd7', 'd8', 'd10'])
  })

  it('switches with ⌃1–⌃9 on a Mac and Alt 1–9 elsewhere, the personal profile first', () => {
    const all = profiles(3)
    expect(profileForKey(all, key(1, { ctrlKey: true }), true)).toBe(PERSONAL)
    expect(profileForKey(all, key(3, { ctrlKey: true }), true)).toBe('d2')
    expect(profileForKey(all, key(2, { altKey: true }), false)).toBe('d1')
    // Not ours: ⌘2 (the browser's tabs), Ctrl 2 off a Mac, a profile that does not exist.
    expect(profileForKey(all, key(2, { metaKey: true }), true)).toBeUndefined()
    expect(profileForKey(all, key(2, { ctrlKey: true }), false)).toBeUndefined()
    expect(profileForKey(all, key(9, { ctrlKey: true }), true)).toBeUndefined()
  })
})
