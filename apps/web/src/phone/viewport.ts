/**
 * Keeps the phone thread's document in place. The app sizes the web view above the keyboard (the chat's composer is native, under
 * the web view), but when a field in the thread takes the keyboard (a side chat's, a search) WebKit still scrolls the document to
 * reveal it. The root is fixed to the web view (styles.css), and any scroll WebKit applies to the document is undone.
 */
/**
 * The app's chrome floats over the thread (apps/mobile ChatPage): a bar of glass buttons at the top and the composer at the bottom. The
 * thread still fills the screen and scrolls under them; these insets are how far its first and last lines rest clear of them
 * (styles.css, "phone chrome").
 */
export function setInsets({ top, bottom }: { top: number; bottom: number }) {
  const style = document.documentElement.style
  const pinned =
    lift > 0
      ? [...document.querySelectorAll<HTMLElement>('[data-slot="message-scroller-viewport"]')]
          .filter((v) => v.getClientRects().length > 0 && !(v.getAttribute('data-scrollable') ?? '').split(' ').includes('end'))
          .map((v) => ({ v, gap: v.scrollHeight - v.clientHeight - v.scrollTop }))
      : []
  style.setProperty('--phone-top', `${Math.max(0, top)}px`)
  style.setProperty('--phone-bottom', `${Math.max(0, bottom)}px`)
  for (const { v, gap } of pinned) v.scrollTop = v.scrollHeight - v.clientHeight - gap
}

export function pinDocument() {
  const viewport = window.visualViewport
  const pin = () => {
    if (window.scrollY !== 0 || (viewport && viewport.offsetTop !== 0)) window.scrollTo(0, 0)
  }
  viewport?.addEventListener('resize', pin)
  viewport?.addEventListener('scroll', pin)
  window.addEventListener('scroll', pin)
  pin()
}

/**
 * The keyboard, as the app tells it once per change (the web view is never resized, so nothing here runs per keyboard frame on the
 * app's side). With the app's own field focused, the transcripts' bottom room grows by `lift` (the composer rides that much higher)
 * over the keyboard's duration and curve; a transcript that was at its end stays pinned to it, so its last message rises with the
 * composer, and one being read further up never moves. With a field in the thread focused (a side chat's, a search), the whole
 * thread ends above the keyboard instead.
 */
export function setKeyboard({ height, lift, duration }: { height: number; lift: number; duration: number }) {
  const web = height > 0 && editable(document.activeElement)
  document.documentElement.style.setProperty('--phone-web-keyboard', `${web ? height : 0}px`)
  animateLift(web ? 0 : lift, duration)
}

let lift = 0
let frame = 0

/** Transcripts, the reply and queue chips, the Needs action pill and the bottom scroll edge: what makes room for the composer. */
const ROOMY = '[data-slot="message-scroller-content"], [data-phone-composer], [data-attention-pill], [data-phone-edge="bottom"]'
function animateLift(to: number, duration: number) {
  cancelAnimationFrame(frame)
  const from = lift
  if (from === to) return
  const root = document.documentElement.style
  // At its end as the scroller itself sees it (it marks a viewport that can still scroll toward its end), and how far that end sits
  // from the bottom of the scroll range, kept as the room changes.
  const pinned = [...document.querySelectorAll<HTMLElement>('[data-slot="message-scroller-viewport"]')]
    .filter((v) => v.getClientRects().length > 0 && !(v.getAttribute('data-scrollable') ?? '').split(' ').includes('end'))
    .map((v) => ({ v, gap: v.scrollHeight - v.scrollTop - v.clientHeight }))
  const roomy = [...document.querySelectorAll<HTMLElement>(ROOMY)]
  const start = performance.now()
  // Each frame sets the room on the few elements that use it (`--phone-lift-now` does not inherit, so the rest of the document keeps its
  // styles), then pins the transcripts that were at their end. The last frame moves the value to the root, for transcripts drawn later.
  const step = (now: number) => {
    const t = duration > 0 ? Math.min(1, (now - start) / duration) : 1
    lift = from + (to - from) * keyboardCurve(t)
    if (t < 1) for (const el of roomy) el.style.setProperty('--phone-lift-now', `${lift}px`)
    else {
      root.setProperty('--phone-lift', `${to}px`)
      for (const el of roomy) el.style.removeProperty('--phone-lift-now')
    }
    for (const { v, gap } of pinned) v.scrollTop = v.scrollHeight - v.clientHeight - gap
    if (t < 1) frame = requestAnimationFrame(step)
  }
  step(start + 16)
}

/** UIKit's keyboard curve (fast initial acceleration matching the native spring, soft settle). */
const keyboardCurve = bezier(0.22, 1, 0.36, 1)

function bezier(x1: number, y1: number, x2: number, y2: number) {
  const at = (a: number, b: number, t: number) => 3 * a * t * (1 - t) ** 2 + 3 * b * t ** 2 * (1 - t) + t ** 3
  return (x: number) => {
    if (x <= 0 || x >= 1) return Math.min(1, Math.max(0, x))
    let lo = 0
    let hi = 1
    for (let i = 0; i < 24; i++) {
      const mid = (lo + hi) / 2
      if (at(x1, x2, mid) < x) lo = mid
      else hi = mid
    }
    return at(y1, y2, (lo + hi) / 2)
  }
}

function editable(el: Element | null): boolean {
  if (!el || el === document.body) return false
  if (el instanceof HTMLTextAreaElement) return true
  if (el instanceof HTMLInputElement) return !['button', 'checkbox', 'radio', 'submit', 'reset', 'range', 'color', 'file'].includes(el.type)
  return el instanceof HTMLElement && el.isContentEditable
}
