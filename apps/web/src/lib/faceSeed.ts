import { FACE_PALETTES, facePalette } from '../components/DorkFace'

/** The seed a dork's face (DorkFace) is drawn from: the one New dork previewed and saved, else its id (every dork made before). */
export const faceSeedOf = (dork: { id: string; faceSeed?: string }) => dork.faceSeed ?? dork.id

/** A fresh face for New dork's dice: short and URL-safe, as the server keeps it. */
export const newFaceSeed = () => crypto.randomUUID().slice(0, 8)

/**
 * A fresh seed whose colour is the one fewest of `existing` dorks wear, so the first dorks (three of six colours by chance would
 * often repeat) come out in different colours. `avoid` (the colour on show) is skipped when another colour is as free. Ties are random.
 */
export function pickFaceSeed(existing: { id: string; faceSeed?: string }[], avoid?: number, make: () => string = newFaceSeed) {
  const used = Array.from({ length: FACE_PALETTES }, () => 0)
  for (const d of existing) used[facePalette(faceSeedOf(d))]!++
  const least = Math.min(...used.filter((_, i) => i !== avoid || FACE_PALETTES === 1))
  for (let tries = 0; tries < 500; tries++) {
    const seed = make()
    const p = facePalette(seed)
    if (p !== avoid && used[p] === least) return seed
  }
  return make()
}
