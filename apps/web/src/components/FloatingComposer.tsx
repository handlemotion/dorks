import { useLayoutEffect, useRef, type ReactNode } from 'react'

/** A dork's thread scrolls under its two floating elements, the header pill (48px) and the composer: the transcript starts below the pill... */
export const FLOAT_TOP = 'pt-16'
/** ...and ends above the composer's own height (`--composer-h`, kept by FloatingComposer on the thread's section), with air under the last line. */
export const FLOAT_BOTTOM = 'pb-[calc(var(--composer-h,0px)+16px)]'

/** The composer where the thread floats it (a dork's messages), else in the page's flow. */
export function ComposerSlot({ floating, children }: { floating: boolean; children: ReactNode }) {
  return floating ? <FloatingComposer>{children}</FloatingComposer> : <>{children}</>
}

/**
 * The composer of a dork's thread, floating over the bottom of the transcript instead of sitting under it: no band behind it, the
 * messages scroll past it and its own fill (a solid card) hides what is beneath. It sits at the bottom of its parent (the thread's
 * relative section) and publishes its height there as `--composer-h`, which the transcript's padding and the scroll buttons read.
 */
export function FloatingComposer({ children }: { children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = box.current
    const host = el?.parentElement
    if (!el || !host) return
    const publish = () => host.style.setProperty('--composer-h', `${el.offsetHeight}px`)
    publish()
    const watch = new ResizeObserver(publish)
    watch.observe(el)
    return () => {
      watch.disconnect()
      host.style.removeProperty('--composer-h')
    }
  }, [])
  // The wrapper lets clicks through to the messages beside the card; the card itself takes them.
  return (
    <div ref={box} className="pointer-events-none absolute inset-x-0 bottom-0 z-20 [&>*]:pointer-events-auto">
      {children}
    </div>
  )
}
