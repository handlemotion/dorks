import { LINK_CARD } from '@dorks/shared'

export type AgentImageAttachment = { src: string; alt: string }
export type AgentResponseParts = {
  /** The prose markdown, with images removed so text never wraps beside a screenshot. */
  body: string
  /** Every screenshot/image referenced in the response, in reading order (deduplicated by `src`). */
  images: AgentImageAttachment[]
}

/** A fenced code block (``` or ~~~), or one still open at the end of a streaming reply. */
const FENCE = /^[ \t]*(([`~])\2{2,})[^\n]*\n[\s\S]*?(?:^[ \t]*\1\2*[ \t]*$|(?![\s\S]))/m
/** Markdown images (`![alt](src)` or `![alt](src "title")`). */
const IMAGE = /!\[([^\]]*)\]\(\s*([^)\s]+)(?:\s+"[^"]*")?\s*\)/g
/** A shared link (`[text](https://… "dorks-link")`, @dorks/shared `linkCardMarkdown`). */
const CARD_LINK = new RegExp(String.raw`\[[^\]\n]*\]\([ \t]*https?:[^)\s]+[ \t]+"${LINK_CARD}"[ \t]*\)`, 'gi')
/** A line containing only a shared link (and optional spaces). */
const STANDALONE_CARD_LINE = new RegExp(String.raw`^[ \t]*\[[^\]\n]*\]\([ \t]*https?:[^)\s]+[ \t]+"${LINK_CARD}"[ \t]*\)[ \t]*$`, 'i')
/** An image still being written at the end of a streaming reply (`![alt](sr`). */
const PARTIAL_IMAGE = /!\[[^\]]*(\]\([^)]*)?$/
/** What may stand on an attachment's line beside it: only a list marker and spaces. */
const LIST_MARKER = /^[ \t]*(?:[-*+]|\d+[.)])?[ \t]*$/
/** Leading list marker and indentation on a line, kept intact when removing an image beside text. */
const LIST_LEAD = /^[ \t]*(?:(?:[-*+]|\d+[.)])[ \t]+)?/
/** Inline code, blanked to the same length so examples in backticks stay text. */
const blankCode = (line: string) => line.replace(/`[^`\n]*`/g, (code) => ' '.repeat(code.length))
/** Characters that may sit directly before an inline link without starting a new block. */
const BEFORE_INLINE = /[\s([{"'*_~<]/
/** Characters that signal prose glued directly after a shared link with no separator. */
const AFTER_GLUED = /^[\p{L}\p{N}]/u

type Span = { start: number; end: number; replacement: string }

/** Applies non-overlapping replacements to `line` from right to left. */
function applySpans(line: string, spans: Span[]): string {
  let out = line
  for (let i = spans.length - 1; i >= 0; i--) {
    const { start, end, replacement } = spans[i]!
    out = out.slice(0, start) + replacement + out.slice(end)
  }
  return out
}

function collectImages(line: string, imageMatches: RegExpMatchArray[], images: AgentImageAttachment[], seenImages: Set<string>) {
  for (const m of imageMatches) {
    const parsed = new RegExp(IMAGE.source).exec(line.slice(m.index!, m.index! + m[0].length))
    const src = parsed?.[2]
    if (!src || seenImages.has(src)) continue
    seenImages.add(src)
    images.push({ src, alt: parsed[1] ?? '' })
  }
}

function tidyRemovedImageSpacing(original: string, cleaned: string): string {
  const lead = LIST_LEAD.exec(original)?.[0] ?? ''
  const rest = cleaned
    .slice(lead.length)
    .replace(/^[ \t]+/, '')
    .replace(/[ \t]{2,}/g, ' ')
    .trimEnd()
  if (lead && cleaned.startsWith(lead)) return `${lead}${rest}`
  return cleaned
    .replace(/^[ \t]+/, '')
    .replace(/[ \t]{2,}/g, ' ')
    .trimEnd()
}

function cleanProseLine(line: string, images: AgentImageAttachment[], seenImages: Set<string>): string | undefined {
  const masked = blankCode(line)
  const imageMatches = [...masked.matchAll(IMAGE)]
  if (imageMatches.length === 0) return line

  collectImages(line, imageMatches, images, seenImages)

  const removeAll: Span[] = imageMatches.map((m) => ({ start: m.index!, end: m.index! + m[0].length, replacement: '' }))
  if (LIST_MARKER.test(applySpans(masked, removeAll))) return undefined

  const cleaned = applySpans(line, removeAll)
  return tidyRemovedImageSpacing(line, cleaned)
}

function splitGluedLinksInLine(line: string): string {
  const masked = blankCode(line)
  const imageMatches = [...masked.matchAll(IMAGE)]
  const cardMatches = [...masked.matchAll(CARD_LINK)].filter((m) => {
    const start = m.index!
    const end = start + m[0].length
    return !imageMatches.some((im) => start >= im.index! && end <= im.index! + im[0].length)
  })
  if (cardMatches.length === 0) return line

  const spans: Span[] = []
  for (const m of cardMatches) {
    const start = m.index!
    const end = start + m[0].length
    const prev = start > 0 ? line[start - 1]! : ''
    const next = line.slice(end)
    const before = prev && !BEFORE_INLINE.test(prev) ? '\n\n' : ''
    const after = AFTER_GLUED.test(next) ? '\n\n' : ''
    if (before || after) spans.push({ start, end, replacement: `${before}${line.slice(start, end)}${after}` })
  }
  return spans.length > 0 ? applySpans(line, spans) : line
}

function separateLinksInProse(segment: string): string {
  const expanded = segment.split('\n').flatMap((line) => splitGluedLinksInLine(line).split('\n'))
  const out: string[] = []
  for (let i = 0; i < expanded.length; i++) {
    const line = expanded[i]!
    const isStandalone = STANDALONE_CARD_LINE.test(line)
    if (isStandalone && out.length > 0 && out.at(-1)!.trim() !== '') out.push('')
    out.push(isStandalone ? line.trim() : line)
    if (isStandalone && i + 1 < expanded.length && expanded[i + 1]!.trim() !== '') out.push('')
  }
  return out.join('\n')
}

/**
 * Keeps shared `link_share` references (`"dorks-link"`) on their own markdown paragraph when an agent placed one
 * alone on a single-newline line or glued it directly next to prose with no separator.
 *
 * - Genuine inline sentence links (spaces around them, or trailing punctuation) and bullet items stay inline.
 * - Fenced code blocks and inline code spans are untouched.
 */
export function separateSharedLinks(full: string): string {
  if (!full.includes(LINK_CARD)) return full
  const segments: string[] = []
  let rest = full
  for (;;) {
    const fence = FENCE.exec(rest)
    if (!fence) break
    segments.push(separateLinksInProse(rest.slice(0, fence.index)))
    segments.push(fence[0])
    rest = rest.slice(fence.index + fence[0].length)
  }
  segments.push(separateLinksInProse(rest))
  return segments.join('').replace(/\n{3,}/g, '\n\n')
}

/**
 * Splits an agent's final response into clean prose (`body`) and bottom screenshot attachments (`images`).
 *
 * - Images outside code are moved to `images`, so text (such as a `Preview:` link) never wraps beside a screenshot.
 * - Shared links (`"dorks-link"`) on their own line or glued directly against prose are separated into their own paragraph.
 * - Fenced code blocks and inline code spans are untouched.
 */
export function splitAgentResponse(full: string, streaming = false): AgentResponseParts {
  const images: AgentImageAttachment[] = []
  const seenImages = new Set<string>()
  const proseSegments: string[] = []

  const processProse = (segment: string, isTail: boolean) => {
    const text = streaming && isTail ? segment.replace(PARTIAL_IMAGE, '') : segment
    const outLines: string[] = []
    for (const line of text.split('\n')) {
      const cleaned = cleanProseLine(line, images, seenImages)
      if (cleaned !== undefined) outLines.push(cleaned)
    }
    proseSegments.push(outLines.join('\n'))
  }

  let rest = full
  for (;;) {
    const fence = FENCE.exec(rest)
    if (!fence) break
    processProse(rest.slice(0, fence.index), false)
    proseSegments.push(fence[0])
    rest = rest.slice(fence.index + fence[0].length)
  }
  processProse(rest, true)

  const body = separateSharedLinks(proseSegments.join(''))
    .replace(/\n{3,}/g, '\n\n')
    .trim()

  return { body, images }
}
