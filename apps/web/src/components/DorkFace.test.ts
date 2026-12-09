import { describe, expect, it } from 'vite-plus/test'
import { faceCode, faceTraits, parseFaceCode } from './DorkFace'

describe('face codes', () => {
  it('reads back every face it writes', () => {
    for (let i = 0; i < 200; i++) {
      const traits = faceTraits(`dork-${i}`)
      expect(parseFaceCode(faceCode(traits))).toEqual(traits)
    }
  })

  it('names the app icon face', () => {
    expect(parseFaceCode('i-022-h')).toEqual({ palette: 4, glasses: 'none', gap: 'mid', eyes: 'mid', mood: 'happy' })
  })

  it('reads the two exaggerated shapes', () => {
    expect(parseFaceCode('V-002-H')?.gap).toBe('tight')
    expect(parseFaceCode('V-042-H')?.gap).toBe('sides')
  })

  it('rejects codes outside the alphabet', () => {
    expect(parseFaceCode('X-022-H')).toBeUndefined()
    expect(parseFaceCode('I-322-H')).toBeUndefined()
    expect(parseFaceCode('I-052-H')).toBeUndefined()
    expect(parseFaceCode('I-022-Z')).toBeUndefined()
    expect(parseFaceCode('I022H')).toBeUndefined()
  })
})
