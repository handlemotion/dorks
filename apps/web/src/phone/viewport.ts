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
  style.setProperty('--phone-top', `${Math.max(0, top)}px`)
  style.setProperty('--phone-bottom', `${Math.max(0, bottom)}px`)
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
