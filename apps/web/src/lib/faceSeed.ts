import { FACE_PALETTES, facePalette, faceTraits, type FaceTraits } from '../components/DorkFace'

/** The seed a dork's face (DorkFace) is drawn from: the one New dork previewed and saved, else its id (every dork made before). */
export const faceSeedOf = (dork: { id: string; faceSeed?: string }) => dork.faceSeed ?? dork.id

/** A fresh face for New dork's dice: short and URL-safe, as the server keeps it. */
export const newFaceSeed = () => crypto.randomUUID().slice(0, 8)

/** How many of a face's shape traits (glasses, eye spacing, eye size, mood) differ from another's. */
const shapeChanges = (a: FaceTraits, b: FaceTraits) => (['glasses', 'gap', 'eyes', 'mood'] as const).filter((k) => a[k] !== b[k]).length

/** A reroll changes at least this many of the four shape traits, so the face looks new and not just recoloured. */
const MIN_SHAPE_CHANGES = 3

/**
 * A fresh face seed.
 *
 * First suggestion (no `current`): a colour the fewest of `existing` dorks wear (ties at random), so the first dorks come out in
 * different colours.
 *
 * Reroll (`current` is the face on show): any colour but the one on show, leaning toward colours fewer dorks wear (weight
 * 1 / (1 + uses)), and a face that differs from the one on show in at least three of glasses, eye spacing, eye size and mood. Only the
 * least-used colours would flip between two of them whenever two tie, and the face would barely change.
 */
export function pickFaceSeed(existing: { id: string; faceSeed?: string }[], current?: string, make: () => string = newFaceSeed, random: () => number = Math.random) {
  const used = Array.from({ length: FACE_PALETTES }, () => 0)
  for (const d of existing) used[facePalette(faceSeedOf(d))]!++
  const shown = current === undefined ? undefined : faceTraits(current)
  const colours = used.map((_, i) => i).filter((i) => !shown || i !== shown.palette || FACE_PALETTES === 1)
  const weights = shown ? colours.map((i) => 1 / (1 + used[i]!)) : colours.map((i) => (used[i] === Math.min(...colours.map((c) => used[c]!)) ? 1 : 0))
  let r = random() * weights.reduce((a, b) => a + b, 0)
  const target = colours.find((_, k) => (r -= weights[k]!) < 0) ?? colours[colours.length - 1]!
  for (let tries = 0; tries < 2000; tries++) {
    const seed = make()
    const t = faceTraits(seed)
    if (t.palette !== target || seed === current) continue
    if (shown && shapeChanges(t, shown) < MIN_SHAPE_CHANGES) continue
    return seed
  }
  return make()
}
