import { useEffect, useRef, type ComponentProps, type Ref, type RefObject, type UIEvent } from 'react'
import { cn } from '@dorks/ui/cn'
import { usePhoneThread } from '../phone/context'
import { FLOAT_BOTTOM, FLOAT_TOP } from './FloatingComposer'

/** A dork's thread scrolls under its floating header and composer, so the content is padded by their height (and anchors clear the header). */
const PILL_EDGES = { scroller: '', anchor: 'scroll-pt-16', content: `${FLOAT_TOP} ${FLOAT_BOTTOM}` }
/** A worker's transcript runs up behind its whole title bar (48px), where TopFade slides in on scroll; the first message rests close under the bar. */
const BAR_EDGES = { scroller: '-mt-12', anchor: 'scroll-pt-[60px]', content: 'pt-[60px] pb-12' }
/** A right panel's transcript (a subagent's, a side chat): it starts just under the tab bar, where the fade slides in on scroll (`useSlidingFade`). */
const PANEL_EDGES = { scroller: '-mt-12', anchor: '', content: 'pt-12 pb-12' }
/** The phone's top rail is native. */
const PHONE_EDGES = { scroller: '', anchor: '', content: 'pt-6 pb-12' }
export const threadEdges = (floating: boolean, phone: boolean) => (floating ? PILL_EDGES : phone ? PHONE_EDGES : BAR_EDGES)
export const panelThreadEdges = (phone: boolean) => (phone ? PHONE_EDGES : PANEL_EDGES)

/**
 * What scrolls softens and fades as it passes behind the bar above it: four backdrop blurs, each stronger and shorter than the last,
 * under the page's fill (styles.css). The bar itself stays above it (`relative z-20`). The phone's top rail is native.
 */
export function TopFade({ hidden, ref, ...props }: { hidden?: boolean; ref?: Ref<HTMLDivElement> } & Pick<ComponentProps<'div'>, 'style'>) {
  const phone = usePhoneThread()
  if (hidden || phone) return null
  return (
    <div ref={ref} aria-hidden data-top-fade {...props}>
      <div />
      <div />
      <div />
      <div />
    </div>
  )
}

/** How far a panel scrolls before its fade is all the way in: how far the fade reaches under the bar (styles.css). */
const FADE_IN = 40
const FADE_OUT = { '--fade-in': '0px' } as ComponentProps<'div'>['style']

/** A top fade that is out while its scroller rests at the top and slides in with the first pixels scrolled. */
export function useSlidingFade(scroller?: RefObject<HTMLElement | null>) {
  const ref = useRef<HTMLDivElement>(null)
  const sync = (scrollTop: number) => ref.current?.style.setProperty('--fade-in', `${Math.max(0, Math.min(scrollTop, FADE_IN))}px`)
  const onScroll = (e: UIEvent<HTMLElement>) => sync(e.currentTarget.scrollTop)
  useEffect(() => {
    const el = scroller?.current
    if (!el) return
    sync(el.scrollTop)
    const handle = () => sync(el.scrollTop)
    el.addEventListener('scroll', handle, { passive: true })
    return () => el.removeEventListener('scroll', handle)
  }, [scroller])
  return { onScroll, fade: { ref, style: FADE_OUT } }
}

/**
 * A right panel's scrolling body, running up behind the panel's tab bar under the same fade as the chat. Its content starts right under
 * the bar, inside the fade's reach, so the fade slides down with the first pixels scrolled instead of dimming a panel at rest.
 * Callers pad their top by `--bar` (the bar's height, 0 on the phone).
 */
export function PanelScroll({ className, children, ...props }: Omit<ComponentProps<'div'>, 'onScroll'>) {
  const phone = usePhoneThread()
  const { onScroll, fade } = useSlidingFade()
  return (
    <div className={cn('relative flex min-h-0 flex-1 flex-col', phone ? '[--bar:0px]' : '-mt-12 [--bar:48px]')}>
      <div {...props} onScroll={onScroll} className={cn('min-h-0 flex-1 overflow-y-auto', className)}>
        {children}
      </div>
      <TopFade {...fade} />
    </div>
  )
}
