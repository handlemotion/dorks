/** The seed a dork's face (DorkFace) is drawn from: the one New dork previewed and saved, else its id (every dork made before). */
export const faceSeedOf = (dork: { id: string; faceSeed?: string }) => dork.faceSeed ?? dork.id

/** A fresh face for New dork's dice: short and URL-safe, as the server keeps it. */
export const newFaceSeed = () => crypto.randomUUID().slice(0, 8)
