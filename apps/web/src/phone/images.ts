import type { ThreadImage, ThreadResponse } from '../../../mobile/src/lib/threadProtocol'

/** What a lightbox knows about one image (`LightboxImage`), as far as the phone's viewer needs it. */
type Image = { src: string; alt: string; caption?: string; thumb?: string; width?: number; height?: number }

/** The largest image handed over inline (a composer attachment that is not uploaded yet, or the tapped thumbnail's pixels). */
const INLINE_LIMIT = 12_000_000

let opening: HTMLElement | null = null
let hidden: HTMLElement | null = null

/**
 * In the iPhone app, images open in the app's own full-screen viewer, not the web lightbox (which could only cover the thread's web
 * view, under the app's tab bar). The viewer grows from the tapped thumbnail, shown with that thumbnail's pixels until the full image
 * loads; the thumbnail hides while the viewer covers it, so the image seems to lift out of the chat and land back in it.
 */
export async function openImagesOnPhone(images: Image[], index: number, source: HTMLImageElement | null) {
  const channel = window.__DORKS_PHONE__?.channel
  const native = window.ReactNativeWebView
  if (!channel || !native || !images[index]) return
  const [list, preview] = await Promise.all([Promise.all(images.map(threadImage)), source?.currentSrc ? inline(source.currentSrc).catch(() => undefined) : undefined])
  const shown = list[index]
  if (source && source.naturalWidth > 0 && !(shown.width && shown.height)) list[index] = { ...shown, width: source.naturalWidth, height: source.naturalHeight }
  const r = source?.getBoundingClientRect()
  const origin = r && r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < window.innerHeight ? { x: r.x, y: r.y, width: r.width, height: r.height } : undefined
  opening = origin ? source : null
  native.postMessage(JSON.stringify({ kind: 'images', images: list, index, origin, preview, channel }))
}

export function receiveImages({ open }: Extract<ThreadResponse, { kind: 'images' }>) {
  if (hidden) hidden.style.visibility = ''
  hidden = open ? opening : null
  opening = null
  if (hidden) hidden.style.visibility = 'hidden'
}

async function threadImage(image: Image): Promise<ThreadImage> {
  const src = /^https?:/.test(image.src) ? image.src : await inline(image.src)
  return { src, thumb: image.thumb && /^https?:/.test(image.thumb) ? image.thumb : undefined, alt: image.caption ?? image.alt, width: image.width, height: image.height }
}

/** A local image (a blob or data URL the phone cannot reach) as a data URL. A workspace image's displayed copy is a blob URL too. */
async function inline(src: string): Promise<string> {
  if (src.startsWith('data:')) return src
  if (!src.startsWith('blob:')) throw new Error('Not a local image')
  const blob = await (await fetch(src)).blob()
  if (blob.size > INLINE_LIMIT || !blob.type.startsWith('image/')) throw new Error('Image too large to hand over')
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(reader.error)
    reader.onload = () => resolve(reader.result as string)
    reader.readAsDataURL(blob)
  })
}
