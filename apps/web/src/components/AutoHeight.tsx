import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'

/** Eases its height to its content's, so a card that changes what it shows grows or shrinks instead of jumping. */
export function AutoHeight({ children }: { children: ReactNode }) {
  const inner = useRef<HTMLDivElement>(null)
  const [height, setHeight] = useState<number>()
  useLayoutEffect(() => {
    const el = inner.current
    if (!el) return
    const ro = new ResizeObserver(() => setHeight(el.offsetHeight))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return (
    <div style={{ height }} className="overflow-hidden transition-[height] duration-300 ease-out motion-reduce:transition-none">
      <div ref={inner} className="flow-root">
        {children}
      </div>
    </div>
  )
}
