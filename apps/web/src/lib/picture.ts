// Profile pictures and org logos (Settings › Account and Organization): Dorks Cloud takes a PNG, JPEG or WebP of at most 2 MB and
// crops it to a 512 px square itself. A file with a plain border (a logo on a white or transparent canvas, a screenshot with a margin)
// has it trimmed here, or the picture sits inset in its rounded box and its corners never meet the box's. That file, and one the cloud
// would refuse (a large photo, a GIF, a HEIC the browser can decode), is cropped and re-encoded here, so picking any picture works.

const ACCEPTED = ['image/png', 'image/jpeg', 'image/webp']
const MAX_BYTES = 2 * 1024 * 1024
const SIZE = 512
/** The side the border is looked for at: enough to find a margin, cheap on a 12 MP photo. */
const PROBE = 256
/** How far (per channel, 0–255) a pixel may be from the border's colour and still be border: JPEG noise, a faint vignette. */
const TOLERANCE = 24
/** The most of each side a border may take. Wider, it is the picture's own background (a mark on a brand colour), kept. */
const MAX_BORDER = 0.125

/** What the file picker offers. */
export const PICTURE_ACCEPT = 'image/png,image/jpeg,image/webp,image/gif,image/heic,image/avif'

type Box = { x: number; y: number; w: number; h: number }

/** The file as it is when the cloud takes it and it has no border to trim, else a centred square WebP of what is inside the border. */
export async function preparePicture(file: File): Promise<Blob> {
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file)
  } catch {
    if (ACCEPTED.includes(file.type) && file.size <= MAX_BYTES) return file
    throw new Error('That file is not a picture this app can read. Choose a PNG, JPEG or WebP.')
  }
  try {
    const full = { x: 0, y: 0, w: bitmap.width, h: bitmap.height }
    const content = contentBox(bitmap) ?? full
    const trimmed = content.w < full.w || content.h < full.h
    if (!trimmed && ACCEPTED.includes(file.type) && file.size <= MAX_BYTES) return file
    const side = Math.min(content.w, content.h)
    const sx = content.x + (content.w - side) / 2
    const sy = content.y + (content.h - side) / 2
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = Math.min(SIZE, side)
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Could not prepare the picture')
    ctx.drawImage(bitmap, sx, sy, side, side, 0, 0, canvas.width, canvas.height)
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/webp', 0.9))
    if (!blob) throw new Error('Could not prepare the picture')
    return blob
  } finally {
    bitmap.close()
  }
}

/**
 * The part of the picture inside a thin plain border, in its own pixels, or null without one. The border is the colour all four corners
 * share (any fully transparent pixel counts as the same); corners that differ mean there is none, and so does one wider than MAX_BORDER.
 * Found on a small copy: its pixels where picture meets border are a blend of the two, so they count as picture and nothing is cut.
 */
function contentBox(bitmap: ImageBitmap): Box | null {
  const scale = Math.min(1, PROBE / Math.max(bitmap.width, bitmap.height))
  const w = Math.max(1, Math.round(bitmap.width * scale))
  const h = Math.max(1, Math.round(bitmap.height * scale))
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return null
  ctx.drawImage(bitmap, 0, 0, w, h)
  const px = ctx.getImageData(0, 0, w, h).data
  const at = (x: number, y: number) => (y * w + x) * 4
  const same = (a: number, b: number) => {
    if (px[a + 3]! === 0 && px[b + 3]! === 0) return true
    for (let i = 0; i < 4; i++) if (Math.abs(px[a + i]! - px[b + i]!) > TOLERANCE) return false
    return true
  }
  const corner = at(0, 0)
  if (![at(w - 1, 0), at(0, h - 1), at(w - 1, h - 1)].every((c) => same(corner, c))) return null
  let top = h,
    bottom = -1,
    left = w,
    right = -1
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (same(corner, at(x, y))) continue
      if (y < top) top = y
      if (y > bottom) bottom = y
      if (x < left) left = x
      if (x > right) right = x
    }
  }
  if (bottom < 0) return null // one colour throughout: nothing to trim to
  if (top === 0 && left === 0 && bottom === h - 1 && right === w - 1) return null
  if (Math.max(left, w - 1 - right) > w * MAX_BORDER || Math.max(top, h - 1 - bottom) > h * MAX_BORDER) return null
  const x0 = Math.max(0, Math.floor(left / scale))
  const y0 = Math.max(0, Math.floor(top / scale))
  const x1 = Math.min(bitmap.width, Math.ceil((right + 1) / scale))
  const y1 = Math.min(bitmap.height, Math.ceil((bottom + 1) / scale))
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
}
