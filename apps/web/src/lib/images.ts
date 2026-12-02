import { phoneImageFetch } from '../phone/transport'

/** A shared image's URL (`…/images/<id>`), as the server's smaller copy at `width` px; any other URL as it is. */
export function sizedImage(src: string, width: number): string {
  return /\/images\/[0-9a-f]{32}$/.test(src) ? `${src}?w=${width}` : src
}

/** Tiles, the viewer's thumbnail strip, small previews: 2x a ~300 px tile. */
export const THUMB_WIDTH = 640
/** A screenshot in the thread (up to 360 px tall, wide desktop shots stay crisp at 2x). */
export const INLINE_WIDTH = 1920

async function fetchImage(src: string): Promise<Blob> {
  const response = await (phoneImageFetch(src) ?? fetch)(src)
  if (!response.ok) throw new Error('Image request failed')
  const image = await response.blob()
  if (!image.type.startsWith('image/')) throw new Error('Response is not an image')
  return image
}

async function asPng(image: Blob): Promise<Blob> {
  if (image.type === 'image/png') return image
  const url = URL.createObjectURL(image)
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    const canvas = document.createElement('canvas')
    canvas.width = img.naturalWidth
    canvas.height = img.naturalHeight
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Could not create an image canvas')
    context.drawImage(img, 0, 0)
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Could not encode the image'))), 'image/png')
    })
  } finally {
    URL.revokeObjectURL(url)
  }
}

export async function copyImage(src: string): Promise<void> {
  if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') throw new Error('Image clipboard is unavailable')
  // WebKit requires write() in the click itself. The ClipboardItem holds the image while it is fetched and encoded.
  const png = fetchImage(src).then(asPng)
  await Promise.all([navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]), png])
}

const IMAGE_EXTENSIONS = /\.(?:png|jpe?g|gif|webp|svg|avif|bmp|ico|tiff?)$/i

function downloadName(label: string, type: string): string {
  const subtype = type.slice('image/'.length)
  const extension = subtype === 'jpeg' ? 'jpg' : subtype === 'svg+xml' ? 'svg' : subtype
  const name = label.replace(/[\\/:*?"<>|]/g, '-').trim()
  const suffix = name.match(IMAGE_EXTENSIONS)?.[0].toLowerCase()
  if (suffix === `.${extension}` || (subtype === 'jpeg' && suffix === '.jpeg')) return name
  return `${name.replace(IMAGE_EXTENSIONS, '') || 'image'}.${extension}`
}

export async function downloadImage(src: string, label: string): Promise<void> {
  const image = await fetchImage(src)
  const link = document.createElement('a')
  const url = URL.createObjectURL(image)
  link.href = url
  link.download = downloadName(label, image.type)
  document.body.append(link)
  link.click()
  link.remove()
  // The download can read the object URL after the click returns.
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}
