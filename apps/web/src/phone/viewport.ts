/**
 * Keeps the phone thread's document in place. The app sizes the web view above the keyboard (the chat's composer is native, under
 * the web view), but when a field in the thread takes the keyboard (a side chat's, a search) WebKit still scrolls the document to
 * reveal it. The root is fixed to the web view (styles.css), and any scroll WebKit applies to the document is undone.
 */

/** Matches UIKit's native iOS keyboard animation curve (`UIView.AnimationOptions.curveKeyboard`). */
const KEYBOARD_EASING = 'cubic-bezier(0.38, 0.7, 0.125, 1)'
/** Strong ease-out curve for sent-message transcript glide. */
const SEND_EASING = 'cubic-bezier(0.23, 1, 0.32, 1)'

let lift = 0
let insetsReady = false
let lastBottom = 0
const activeAnimations = new Map<HTMLElement, Animation>()

function prefersReducedMotion(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
}

/** Reads an element's live GPU-composited Y translation so retargeted animations continue seamlessly from the current frame. */
function currentTranslateY(el: HTMLElement): number {
  const transform = getComputedStyle(el).transform
  if (!transform || transform === 'none') return 0
  try {
    return new DOMMatrix(transform).m42
  } catch {
    return 0
  }
}

/** Glides an element on the GPU compositor from `fromY` to `0`, cleanly replacing any in-flight animation on that element. */
function glideElement(el: HTMLElement, fromY: number, duration: number, easing: string) {
  const prev = activeAnimations.get(el)
  if (prev) {
    prev.cancel()
    activeAnimations.delete(el)
  }
  if (Math.abs(fromY) <= 0.5 || duration <= 0 || prefersReducedMotion()) return
  const anim = el.animate([{ transform: `translate3d(0, ${fromY}px, 0)` }, { transform: 'translate3d(0, 0, 0)' }], { duration, easing })
  activeAnimations.set(el, anim)
  const cleanup = () => {
    if (activeAnimations.get(el) === anim) activeAnimations.delete(el)
  }
  anim.addEventListener('finish', cleanup, { once: true })
  anim.addEventListener('cancel', cleanup, { once: true })
}

type ScrollerSnapshot = {
  v: HTMLElement
  content: HTMLElement | null
  beforeTop: number
  pinned: boolean
  gap: number
  visualY: number
}

function visibleScrollers(): ScrollerSnapshot[] {
  return [...document.querySelectorAll<HTMLElement>('[data-slot="message-scroller-viewport"]')]
    .filter((v) => v.getClientRects().length > 0)
    .map((v) => {
      const content = v.querySelector<HTMLElement>('[data-slot="message-scroller-content"]')
      const scrollable = (v.getAttribute('data-scrollable') ?? '').split(' ')
      return {
        v,
        content,
        beforeTop: v.scrollTop,
        pinned: !scrollable.includes('end'),
        gap: Math.max(0, v.scrollHeight - v.scrollTop - v.clientHeight),
        visualY: content ? currentTranslateY(content) : 0,
      }
    })
}

/**
 * The app's chrome floats over the thread (apps/mobile ChatPage): a bar of glass buttons at the top and the composer at the bottom. The
 * thread still fills the screen and scrolls under them; these insets are how far its first and last lines rest clear of them
 * (styles.css, "phone chrome").
 */
export function setInsets({ top, bottom, edgeBottom }: { top: number; bottom: number; edgeBottom?: number }) {
  const style = document.documentElement.style
  const nextBottom = Math.max(0, bottom)
  const scrollers = visibleScrollers()
  style.setProperty('--phone-top', `${Math.max(0, top)}px`)
  style.setProperty('--phone-bottom', `${nextBottom}px`)
  style.setProperty('--phone-edge-bottom', `${Math.max(0, edgeBottom ?? nextBottom)}px`)
  const animate = insetsReady && Math.abs(nextBottom - lastBottom) > 1
  insetsReady = true
  lastBottom = nextBottom
  for (const { v, content, beforeTop, pinned, gap, visualY } of scrollers) {
    if (pinned) v.scrollTop = Math.max(0, v.scrollHeight - v.clientHeight - gap)
    if (!animate || !content) continue
    const shift = v.scrollTop - beforeTop + visualY
    if (Math.abs(shift) > 0.5) glideElement(content, shift, 180, KEYBOARD_EASING)
  }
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
 * Smoothly glides the transcript content up when the user sends a new message, composing cleanly with any in-flight keyboard glide
 * so sending a message while the keyboard docks never snaps or jumps.
 */
export function glideSend(viewport: HTMLElement | null, beforeScrollTop: number) {
  if (!viewport) return
  const content = viewport.querySelector<HTMLElement>('[data-slot="message-scroller-content"]')
  const visualY = content ? currentTranslateY(content) : 0
  const targetTop = Math.max(0, viewport.scrollHeight - viewport.clientHeight)
  if (targetTop - beforeScrollTop > viewport.clientHeight * 1.5) {
    viewport.scrollTop = Math.max(0, targetTop - viewport.clientHeight)
    viewport.scrollTo({ top: targetTop, behavior: prefersReducedMotion() ? 'auto' : 'smooth' })
    return
  }
  viewport.scrollTop = targetTop
  if (!content) return
  const shift = viewport.scrollTop - beforeScrollTop + visualY
  if (Math.abs(shift) > 0.5) glideElement(content, shift, 260, SEND_EASING)
}

/**
 * The keyboard, as the app tells it once per change (the web view is never resized). Commits `--phone-lift` immediately in both
 * directions (no deferred timer or `fill: 'forwards'`) and glides content and floaters from their live visual position purely on the
 * GPU compositor — 100% interruptible and immune to races when sending a message while the keyboard docks.
 */
export function setKeyboard({ height, lift: nextLift, duration }: { height: number; lift: number; duration: number }) {
  const web = height > 0 && editable(document.activeElement)
  document.documentElement.style.setProperty('--phone-web-keyboard', `${web ? height : 0}px`)
  animateLift(web ? 0 : nextLift, duration)
}

function animateLift(to: number, duration: number) {
  if (to === lift) return
  const from = lift
  lift = to
  const root = document.documentElement.style
  const scrollers = visibleScrollers()
  const floaters = [...document.querySelectorAll<HTMLElement>('[data-phone-composer], [data-attention-pill], [data-phone-edge="bottom"]')]
    .filter((el) => el.getClientRects().length > 0)
    .map((el) => ({ el, visualY: currentTranslateY(el) }))

  // Commit the target bottom room once up front so the DOM is already in its settled state from frame 0.
  root.setProperty('--phone-lift', `${to}px`)
  const delta = to - from

  for (const { v, content, beforeTop, pinned, gap, visualY } of scrollers) {
    if (pinned) v.scrollTop = Math.max(0, v.scrollHeight - v.clientHeight - gap)
    if (!content) continue
    if (duration <= 0) {
      glideElement(content, 0, 0, KEYBOARD_EASING)
      continue
    }
    const shift = v.scrollTop - beforeTop + visualY
    if (Math.abs(shift) > 0.5) glideElement(content, shift, duration, KEYBOARD_EASING)
  }

  for (const { el, visualY } of floaters) {
    if (duration <= 0) {
      glideElement(el, 0, 0, KEYBOARD_EASING)
      continue
    }
    const startY = delta + visualY
    if (Math.abs(startY) > 0.5) glideElement(el, startY, duration, KEYBOARD_EASING)
  }
}

function editable(el: Element | null): boolean {
  if (!el || el === document.body) return false
  if (el instanceof HTMLTextAreaElement) return true
  if (el instanceof HTMLInputElement) return !['button', 'checkbox', 'radio', 'submit', 'reset', 'range', 'color', 'file'].includes(el.type)
  return el instanceof HTMLElement && el.isContentEditable
}
