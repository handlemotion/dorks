import { describe, expect, it } from 'vite-plus/test'
import { faceRestState } from './DorkIcon'

describe('faceRestState', () => {
  it('is red once the dork failed and grey asleep, as its ball shows', () => {
    expect(faceRestState('error')).toBe('error')
    expect(faceRestState('sleeping')).toBe('asleep')
  })
  it('never moves: a working or idle dork wears its own colour at rest', () => {
    for (const s of ['working', 'creating', 'waking', 'idle', undefined] as const) expect(faceRestState(s)).toBe('awake')
  })
})
