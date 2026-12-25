import { describe, expect, it } from 'vite-plus/test'
import { faceCode, facePalette, faceTraits } from '../components/DorkFace'
import { pickFaceSeed } from './faceSeed'

describe('pickFaceSeed', () => {
  it('gives the first dorks different colours', () => {
    const dorks: { id: string; faceSeed: string }[] = []
    for (let i = 0; i < 6; i++) dorks.push({ id: `d${i}`, faceSeed: pickFaceSeed(dorks) })
    expect(new Set(dorks.map((d) => facePalette(d.faceSeed))).size).toBe(6)
  })

  it('suggests a colour no dork wears first', () => {
    const taken = Array.from({ length: 4 }, (_, i) => ({ id: `taken-${i}` }))
    const used = new Set(taken.map((d) => facePalette(d.id)))
    for (let i = 0; i < 20; i++) expect(used.has(facePalette(pickFaceSeed(taken)))).toBe(false)
  })

  it('rerolls through many colours, not two, even when two colours tie for least used', () => {
    // Four colours worn once each, two free: the old picker flipped between the two free ones forever.
    const dorks: { id: string; faceSeed: string }[] = []
    for (let i = 0; i < 4; i++) dorks.push({ id: `d${i}`, faceSeed: pickFaceSeed(dorks) })
    let cur = pickFaceSeed(dorks)
    const colours = new Set<number>()
    for (let i = 0; i < 40; i++) {
      const next = pickFaceSeed(dorks, cur)
      expect(facePalette(next)).not.toBe(facePalette(cur))
      colours.add(facePalette(next))
      cur = next
    }
    expect(colours.size).toBeGreaterThanOrEqual(5)
  })

  it('changes the face on every reroll, not just its colour', () => {
    let cur = pickFaceSeed([])
    const codes = new Set([faceCode(faceTraits(cur))])
    for (let i = 0; i < 8; i++) {
      const next = pickFaceSeed([], cur)
      const [a, b] = [faceTraits(cur), faceTraits(next)]
      const changed = (['glasses', 'gap', 'eyes', 'mood'] as const).filter((k) => a[k] !== b[k]).length
      expect(changed).toBeGreaterThanOrEqual(3)
      expect(faceCode(b)).not.toBe(faceCode(a))
      codes.add(faceCode(b))
      cur = next
    }
    // pickFaceSeed only compares against `cur` (not earlier rolls), so a later roll can revisit an earlier face.
    expect(codes.size).toBeGreaterThanOrEqual(5)
  })

  it('still leans toward colours fewer dorks wear', () => {
    // Every dork in palette 0 or 1; rerolls from palette 2 should mostly land on the unworn ones.
    const worn = Array.from({ length: 400 }, (_, i) => `w${i}`)
      .filter((id) => facePalette(id) < 2)
      .slice(0, 20)
      .map((id) => ({ id }))
    const start = Array.from({ length: 400 }, (_, i) => `s${i}`).find((s) => facePalette(s) === 2)!
    let worn01 = 0
    for (let i = 0; i < 200; i++) if (facePalette(pickFaceSeed(worn, start)) < 2) worn01++
    expect(worn01).toBeLessThan(40)
  })
})
