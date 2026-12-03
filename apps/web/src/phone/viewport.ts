/**
 * Keeps the phone thread's composer above the keyboard whatever the native page does. The host resizes the web view with the
 * keyboard, but WebKit also reports the keyboard as a smaller visual viewport and scrolls the page to reveal the focused field. When
 * the resize lags or does not happen, the layout viewport stays full height and the composer sits behind the keyboard. So the root
 * is sized to the visual viewport (--phone-viewport-height), and any scroll WebKit applied to the document is undone.
 */
export function followVisualViewport() {
  const viewport = window.visualViewport
  if (!viewport) return
  const root = document.documentElement
  const sync = () => {
    // Under 1px of difference is rounding, not a keyboard: leave the page to its normal full height.
    const covered = window.innerHeight - viewport.height - viewport.offsetTop
    if (covered > 1) root.style.setProperty('--phone-viewport-height', viewport.height + 'px')
    else root.style.removeProperty('--phone-viewport-height')
    if (window.scrollY !== 0 || viewport.offsetTop !== 0) window.scrollTo(0, 0)
  }
  viewport.addEventListener('resize', sync)
  viewport.addEventListener('scroll', sync)
  window.addEventListener('scroll', sync)
  sync()
}
