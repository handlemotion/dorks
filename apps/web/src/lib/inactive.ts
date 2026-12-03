/**
 * Marks the page `data-inactive` while its window is hidden or another app has focus, and clears it when the window is back in
 * front. styles.css pauses every looping animation (the working dork, shimmering status text, spinners) under it, so a chat that
 * works in the background costs no rendering updates while the owner is in another app.
 */
export function installInactiveFlag() {
  const root = document.documentElement
  const update = () => root.toggleAttribute('data-inactive', document.visibilityState === 'hidden' || !document.hasFocus())
  // Focus moving into a preview's iframe blurs the window while the page keeps focus: read hasFocus once focus has settled.
  const settle = () => window.setTimeout(update, 0)
  window.addEventListener('focus', update)
  window.addEventListener('blur', settle)
  document.addEventListener('visibilitychange', update)
  update()
}
