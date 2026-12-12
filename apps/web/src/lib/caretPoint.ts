/** The styles that decide where a textarea's text wraps, copied onto a hidden copy of it to measure. */
const COPIED = [
  'boxSizing',
  'width',
  'paddingTop',
  'paddingRight',
  'paddingBottom',
  'paddingLeft',
  'borderTopWidth',
  'borderRightWidth',
  'borderBottomWidth',
  'borderLeftWidth',
  'fontFamily',
  'fontSize',
  'fontWeight',
  'fontStyle',
  'fontVariant',
  'fontFeatureSettings',
  'letterSpacing',
  'wordSpacing',
  'lineHeight',
  'textTransform',
  'textIndent',
  'tabSize',
] as const

/**
 * Where character `index` of a textarea is drawn, in px from its top left corner, after its scroll: a hidden copy of the field with
 * the same wrapping holds the text up to `index`, and a mark there gives the spot. `height` is one line's.
 */
export function caretPoint(el: HTMLTextAreaElement, index: number) {
  const style = getComputedStyle(el)
  const copy = document.createElement('div')
  for (const key of COPIED) copy.style[key] = style[key]
  Object.assign(copy.style, { position: 'absolute', top: '0', left: '-9999px', visibility: 'hidden', whiteSpace: 'pre-wrap', overflowWrap: 'break-word', overflow: 'hidden' })
  copy.textContent = el.value.slice(0, index)
  const mark = document.createElement('span')
  mark.textContent = el.value.slice(index) || '.'
  copy.append(mark)
  document.body.append(copy)
  const point = { left: mark.offsetLeft - el.scrollLeft, top: mark.offsetTop - el.scrollTop, height: parseFloat(style.lineHeight) || 20 }
  copy.remove()
  return point
}
