/**
 * Images this tab attached to messages, shown from their local copies (object URLs) by image id: a message's attachments show in its
 * bubble while they upload, and when the transcript's copy of the message replaces it they do not load again from the server. Kept for
 * the life of the page; a reload shows the server's.
 */
const local = new Map<string, string>()

type ImageUrl = (id: string, width?: number) => string
const wrapped = new WeakMap<ImageUrl, ImageUrl>()

/** Shows image `id` from `url` in this tab. */
export const showLocally = (id: string, url: string) => void local.set(id, url)

/** `imageUrl`, but an image this tab sent is its local copy. The same function for the same `imageUrl` (the thread caches by it). */
export function localImageUrl(imageUrl: ImageUrl): ImageUrl {
  let url = wrapped.get(imageUrl)
  if (!url) wrapped.set(imageUrl, (url = (id, width) => local.get(id) ?? imageUrl(id, width)))
  return url
}

/** The upload of an attachment still on its way, tried again from its local copy each time it is called after one failed. */
export function uploadOnce(image: { ready?: Promise<string>; preview?: string }, upload: (image: Blob) => Promise<string>): () => Promise<string> {
  let attempt = image.ready ?? Promise.reject(new Error('Nothing to upload'))
  attempt.catch(() => {}) // a failure is only reported to the send that awaits it
  return () =>
    (attempt = attempt.catch(async () => {
      if (!image.preview) throw new Error('Could not upload the image')
      return upload(await (await fetch(image.preview)).blob())
    }))
}
