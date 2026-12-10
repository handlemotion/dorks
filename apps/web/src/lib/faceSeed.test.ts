import { describe, expect, it } from 'vite-plus/test'
import { facePalette } from '../components/DorkFace'
import { pickFaceSeed } from './faceSeed'

describe('pickFaceSeed', () => {
  it('gives each of the first dorks a different colour', () => {
    const dorks: { id: string; faceSeed: string }[] = []
    for (let i = 0; i < 6; i++) dorks.push({ id: `d${i}`, faceSeed: pickFaceSeed(dorks) })
    expect(new Set(dorks.map((d) => facePalette(d.faceSeed))).size).toBe(6)
  })

  it('counts a dork without a saved seed by its id', () => {
    const taken = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
    const used = new Set(taken.map((d) => facePalette(d.id)))
    for (let i = 0; i < 20; i++) expect(used.has(facePalette(pickFaceSeed(taken)))).toBe(false)
  })

  it('never repeats the colour on show', () => {
    for (let i = 0; i < 50; i++) expect(facePalette(pickFaceSeed([], 2))).not.toBe(2)
  })
})
