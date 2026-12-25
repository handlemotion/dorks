/**
 * Keeps the phone thread's document in place. The app sizes the web view above the keyboard (the chat's composer is native, under
 * the web view), but when a field in the thread takes the keyboard (a side chat's, a search) WebKit still scrolls the document to
 * reveal it. The root is fixed to the web view (styles.css), and any scroll WebKit applies to the document is undone.
 */

/** Matches UIKit's native iOS keyboard animation curve (`UIView.AnimationOptions.curveKeyboard`). */
const KEYBOARD_EASING = 'cubic-bezier(0.38, 0.7, 0.125, 1)'

let lift = 0
let running: Animation[] = []
let finishTimer: number | undefined

/**
 * The app's chrome floats over the thread (apps/mobile ChatPage): a bar of glass buttons at the top and the composer at the bottom. The
 * thread still fills the screen and scrolls under them; these insets are how far its first and last lines rest clear of them
 * (styles.css, "phone chrome").
 */
export function setInsets({ top, bottom, edgeBottom }: { top: number; bottom: number; edgeBottom?: number }) {
  const style = document.documentElement.style
  const pinned = pinnedScrollers()
  style.setProperty('--phone-top', `${Math.max(0, top)}px`)
  style.setProperty('--phone-bottom', `${Math.max(0, bottom)}px`)
  style.setProperty('--phone-edge-bottom', `${Math.max(0, edgeBottom ?? bottom)}px`)
  for (const { v, gap } of pinned) v.scrollTop = Math.max(0, v.scrollHeight - v.clientHeight - gap)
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
 * The keyboard, as the app tells it once per change (the web view is never resized). Runs as a single layout pass plus a GPU
 * compositor `translate3d` WAAPI animation — zero per-frame layout reflows or `scrollHeight` thrashing — so the transcript glides at
 * 120fps alongside the native composer.
 */
export function setKeyboard({ height, lift: nextLift, duration }: { height: number; lift: number; duration: number }) {
  const web = height > 0 && editable(document.activeElement)
  document.documentElement.style.setProperty('--phone-web-keyboard', `${web ? height : 0}px`)
  animateLift(web ? 0 : nextLift, duration)
}

function pinnedScrollers() {
  return [...document.querySelectorAll<HTMLElement>('[data-slot="message-scroller-viewport"]')]
    .filter((v) => v.getClientRects().length > 0 && !(v.getAttribute('data-scrollable') ?? '').split(' ').includes('end'))
    .map((v) => ({
      v,
      content: v.querySelector<HTMLElement>('[data-slot="message-scroller-content"]'),
      beforeTop: v.scrollTop,
      gap: v.scrollHeight - v.scrollTop - v.clientHeight,
    }))
}

function stopRunning() {
  if (finishTimer !== undefined) {
    window.clearTimeout(finishTimer)
    finishTimer = undefined
    // Commit the pending `--phone-lift` so an interrupted lower can never leave the bottom blur stuck up.
    document.documentElement.style.setProperty('--phone-lift', `${lift}px`)
  }
  for (const anim of running) anim.cancel()
  running = []
}

function animateLift(to: number, duration: number) {
  if (to === lift) return
  stopRunning()
  const from = lift
  lift = to
  const root = document.documentElement.style
  const pinned = pinnedScrollers()
  const floaters = [...document.querySelectorAll<HTMLElement>('[data-phone-composer], [data-attention-pill], [data-phone-edge="bottom"]')].filter((el) => el.getClientRects().length > 0)

  if (duration <= 0) {
    root.setProperty('--phone-lift', `${to}px`)
    for (const { v, gap } of pinned) v.scrollTop = v.scrollHeight - v.clientHeight - gap
    return
  }

  if (to > from) {
    // Rising: apply the new bottom padding once, snap pinned scrollers to the end, then glide the content up from its old position
    // purely on the GPU compositor.
    root.setProperty('--phone-lift', `${to}px`)
    const delta = to - from
    for (const { v, content, beforeTop, gap } of pinned) {
      const nextTop = Math.max(0, v.scrollHeight - v.clientHeight - gap)
      v.scrollTop = nextTop
      const shift = nextTop - beforeTop
      if (content && shift > 0.5) {
        running.push(content.animate([{ transform: `translate3d(0, ${shift}px, 0)` }, { transform: 'translate3d(0, 0, 0)' }], { duration, easing: KEYBOARD_EASING }))
      }
    }
    for (const el of floaters) {
      running.push(el.animate([{ transform: `translate3d(0, ${delta}px, 0)` }, { transform: 'translate3d(0, 0, 0)' }], { duration, easing: KEYBOARD_EASING }))
    }
    return
  }

  // Lowering: glide down on the GPU compositor first, then commit the smaller `--phone-lift` once the animation lands.
  const delta = from - to
  const drops: { v: HTMLElement; drop: number }[] = []
  for (const { v, content, beforeTop } of pinned) {
    const maxAfter = Math.max(0, v.scrollHeight - delta - v.clientHeight)
    const drop = Math.max(0, beforeTop - maxAfter)
    if (content && drop > 0.5) {
      drops.push({ v, drop })
      running.push(content.animate([{ transform: 'translate3d(0, 0, 0)' }, { transform: `translate3d(0, ${drop}px, 0)` }], { duration, easing: KEYBOARD_EASING, fill: 'forwards' }))
    }
  }
  for (const el of floaters) {
    running.push(el.animate([{ transform: 'translate3d(0, 0, 0)' }, { transform: `translate3d(0, ${delta}px, 0)` }], { duration, easing: KEYBOARD_EASING, fill: 'forwards' }))
  }

  if (!running.length) {
    root.setProperty('--phone-lift', `${to}px`)
    return
  }

  finishTimer = window.setTimeout(() => {
    finishTimer = undefined
    root.setProperty('--phone-lift', `${to}px`)
    for (const { v, drop } of drops) v.scrollTop = Math.max(0, v.scrollTop - drop)
    for (const anim of running) anim.cancel()
    running = []
  }, duration)
}

function editable(el: Element | null): boolean {
  if (!el || el === document.body) return false
  if (el instanceof HTMLTextAreaElement) return true
  if (el instanceof HTMLInputElement) return !['button', 'checkbox', 'radio', 'submit', 'reset', 'range', 'color', 'file'].includes(el.type)
  return el instanceof HTMLElement && el.isContentEditable
}
