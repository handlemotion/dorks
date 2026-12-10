/**
 * The iPhone app's scroll edges: where the thread scrolls under the app's floating chrome (the glass bar at the top, the composer at the
 * bottom), it softens into a progressive blur, as iOS 26's soft scroll edge effect does under a bar. The thread scrolls in the web view
 * (its own panes), not in a native scroll view, so UIKit's edge effect cannot follow it; the blur is drawn here, over the content it
 * blurs, and keeps its colours (a sent bubble stays its colour, only softer), with no band, tint or hard line. Its size follows the
 * chrome: the insets the app sends, and the composer's rise with the keyboard (styles.css, "phone scroll edges").
 */
export function PhoneScrollEdges() {
  return (
    <>
      <Edge side="top" />
      <Edge side="bottom" />
    </>
  )
}

/** Three blurs, each stronger and shorter than the last, so the blur grows smoothly toward the screen's edge. */
function Edge({ side }: { side: 'top' | 'bottom' }) {
  return (
    <div data-phone-edge={side} aria-hidden>
      <div />
      <div />
      <div />
    </div>
  )
}
