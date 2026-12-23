import { describe, expect, it } from 'vite-plus/test'
import { dorkIconState, faceRestState } from './DorkIcon'

describe('dorkIconState', () => {
  it('keeps the sleeping face on a sleeping dork with an unread turn', () => {
    expect(dorkIconState('sleeping', { unread: true })).toBe('asleep')
    expect(dorkIconState('idle', { unread: true })).toBe('unread')
  })
})

describe('faceRestState', () => {
  it('is red once the dork failed and grey asleep, as its ball shows', () => {
    expect(faceRestState('error')).toBe('error')
    expect(faceRestState('sleeping')).toBe('asleep')
  })
  it('never moves: a working or idle dork wears its own colour at rest', () => {
    for (const s of ['working', 'creating', 'waking', 'idle', undefined] as const) expect(faceRestState(s)).toBe('awake')
  })
})
