/**
 * Keeps the phone thread's document in place. The app sizes the web view above the keyboard (the chat's composer is native, under
 * the web view), but when a field in the thread takes the keyboard (a side chat's, a search) WebKit still scrolls the document to
 * reveal it. The root is fixed to the web view (styles.css), and any scroll WebKit applies to the document is undone.
 */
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
