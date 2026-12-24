import type { Html } from '@effect/ui/html'

/**
 * Central Icons drawn with Effect UI's SVG builders (Central ships React components only), with the shapes of @dorks/ui/icons. Add an icon here,
 * its path copied from packages/ui/src/lib/central, when a ported view needs it.
 */
const Central = <M>(h: Html.H<M>) =>
  h.svg.attrs({
    xmlns: 'http://www.w3.org/2000/svg',
    width: '24',
    height: '24',
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': '1.5',
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    'aria-hidden': 'true',
  })

export const ChevronDownIcon = <M>(h: Html.H<M>) => Central(h).children(h.path.attr('d', 'M20 9L13.4142 15.5858C12.6332 16.3668 11.3669 16.3668 10.5858 15.5858L4 9'))

export const CheckIcon = <M>(h: Html.H<M>) => Central(h).children(h.path.attr('d', 'M4.75 12.7768L10 19.25L19.25 4.75'))
