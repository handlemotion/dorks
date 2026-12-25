/**
 * Marks the page `data-inactive` while its window is hidden or another app has focus, and clears it when the window is back in
 * front. styles.css pauses every looping animation (the working dork, shimmering status text, spinners) under it, so a chat that
 * works in the background costs no rendering updates while the owner is in another app.
 */
export function installInactiveFlag() {
  const root = document.documentElement
  const isPhone = () => root.hasAttribute('data-phone-thread')
  // In the iOS app's WKWebView, focus lives in the native SwiftUI composer outside the document, so document.hasFocus() is false
  // while the user is actively looking at the thread; phone/connect.ts drives data-inactive from native AppState instead.
  const update = () => {
    if (isPhone()) return
    root.toggleAttribute('data-inactive', document.visibilityState === 'hidden' || !document.hasFocus())
  }
  // While focus is in an embedded frame (a preview, the Computer view), switching apps blurs that frame, not this window, and no
  // event reaches this page; coming back into the frame does not either. So while this window does not hold focus itself, ask
  // hasFocus once a second.
  let timer: number | undefined
  const watch = (on: boolean) => {
    if (on && !isPhone()) timer ??= window.setInterval(update, FRAME_FOCUS_POLL_MS)
    else if (timer !== undefined) {
      window.clearInterval(timer)
      timer = undefined
    }
  }
  window.addEventListener('focus', () => {
    watch(false)
    update()
  })
  window.addEventListener('blur', () => {
    watch(true)
    // Focus moving into a preview's iframe blurs the window while the page keeps focus: read hasFocus once focus has settled.
    window.setTimeout(update, 0)
  })
  document.addEventListener('visibilitychange', update)
  watch(!document.hasFocus())
  update()
}

const FRAME_FOCUS_POLL_MS = 1_000
