import { LINK_CARD, type Block } from '@dorks/shared'

export type AgentImageAttachment = { src: string; alt: string }
export type AgentLinkAttachment = { url: string; text: string }
export type AgentResponseParts = {
  /** The prose markdown, with images and standalone link cards removed and inline link cards demoted to plain links. */
  body: string
  /** Every screenshot/image referenced in the response, in reading order (deduplicated by `src`). */
  images: AgentImageAttachment[]
  /** Every `link_share` card referenced in the response, in reading order (deduplicated by normalized URL). */
  links: AgentLinkAttachment[]
}

/** A fenced code block (``` or ~~~), or one still open at the end of a streaming reply. */
const FENCE = /^[ \t]*(([`~])\2{2,})[^\n]*\n[\s\S]*?(?:^[ \t]*\1\2*[ \t]*$|(?![\s\S]))/m
/** Markdown images (`![alt](src)` or `![alt](src "title")`). */
const IMAGE = /!\[([^\]]*)\]\(\s*([^)\s]+)(?:\s+"[^"]*")?\s*\)/g
/** An image still being written at the end of a streaming reply (`![alt](sr`). */
const PARTIAL_IMAGE = /!\[[^\]]*(\]\([^)]*)?$/
/** A link card (`[text](https://… "dorks-link")`, @dorks/shared `linkCardMarkdown`). */
const CARD_LINK = new RegExp(String.raw`\[([^\]\n]*)\]\([ \t]*(https?:[^)\s]+)[ \t]+"${LINK_CARD}"[ \t]*\)`, 'gi')
/** What may stand on an attachment's line beside it: only a list marker and spaces. */
const LIST_MARKER = /^[ \t]*(?:[-*+]|\d+[.)])?[ \t]*$/
/** Leading list marker and indentation on a line, kept intact when removing an image beside text. */
const LIST_LEAD = /^[ \t]*(?:(?:[-*+]|\d+[.)])[ \t]+)?/
/** Inline code, blanked to the same length so examples in backticks stay text. */
const blankCode = (line: string) => line.replace(/`[^`\n]*`/g, (code) => ' '.repeat(code.length))

/** Normalizes a shared link URL for deduplication across a message and across turns in a thread. */
export function normalizeLinkUrl(url: string): string {
  return url.trim().replace(/\/$/, '')
}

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

function collectAttachments(
  line: string,
  imageMatches: RegExpMatchArray[],
  cardMatches: RegExpMatchArray[],
  images: AgentImageAttachment[],
  seenImages: Set<string>,
  links: AgentLinkAttachment[],
  seenLinks: Set<string>,
) {
  for (const m of imageMatches) {
    const parsed = new RegExp(IMAGE.source).exec(line.slice(m.index!, m.index! + m[0].length))
    const src = parsed?.[2]
    if (!src || seenImages.has(src)) continue
    seenImages.add(src)
    images.push({ src, alt: parsed[1] ?? '' })
  }
  for (const m of cardMatches) {
    const parsed = new RegExp(CARD_LINK.source, 'i').exec(line.slice(m.index!, m.index! + m[0].length))
    const url = parsed?.[2]
    const key = url ? normalizeLinkUrl(url) : ''
    if (!parsed || !url || !key || seenLinks.has(key)) continue
    seenLinks.add(key)
    links.push({ url, text: parsed[1] ?? '' })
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

function cleanProseLine(
  line: string,
  images: AgentImageAttachment[],
  seenImages: Set<string>,
  links: AgentLinkAttachment[],
  seenLinks: Set<string>,
): string | undefined {
  const masked = blankCode(line)
  const imageMatches = [...masked.matchAll(IMAGE)]
  const cardMatches = [...masked.matchAll(CARD_LINK)].filter((m) => {
    const start = m.index!
    const end = start + m[0].length
    return !imageMatches.some((im) => start >= im.index! && end <= im.index! + im[0].length)
  })
  if (imageMatches.length === 0 && cardMatches.length === 0) return line

  collectAttachments(line, imageMatches, cardMatches, images, seenImages, links, seenLinks)

  const removeAll: Span[] = [
    ...imageMatches.map((m) => ({ start: m.index!, end: m.index! + m[0].length, replacement: '' })),
    ...cardMatches.map((m) => ({ start: m.index!, end: m.index! + m[0].length, replacement: '' })),
  ].sort((a, b) => a.start - b.start)
  if (LIST_MARKER.test(applySpans(masked, removeAll))) return undefined

  const editSpans: Span[] = [
    ...imageMatches.map((m) => ({ start: m.index!, end: m.index! + m[0].length, replacement: '' })),
    ...cardMatches.map((m) => {
      const raw = line.slice(m.index!, m.index! + m[0].length)
      const parsed = new RegExp(CARD_LINK.source, 'i').exec(raw)
      return { start: m.index!, end: m.index! + m[0].length, replacement: parsed ? `[${parsed[1]}](${parsed[2]})` : raw }
    }),
  ].sort((a, b) => a.start - b.start)

  const cleaned = applySpans(line, editSpans)
  return imageMatches.length > 0 ? tidyRemovedImageSpacing(line, cleaned) : cleaned
}

/**
 * Splits an agent's final response into clean prose (`body`) and bottom attachments (`images` and `links`).
 *
 * - Images outside code are moved to `images`, so text (such as a `Preview:` link) never wraps beside a screenshot.
 * - Link cards (`"dorks-link"`) outside code are moved to `links`; if a card sat inside a sentence, the sentence keeps a plain
 *   markdown link (rendered as an inline Reference chip) while its card moves to the bottom.
 * - Fenced code blocks and inline code spans are untouched.
 */
export function splitAgentResponse(full: string, streaming = false): AgentResponseParts {
  const images: AgentImageAttachment[] = []
  const seenImages = new Set<string>()
  const links: AgentLinkAttachment[] = []
  const seenLinks = new Set<string>()
  const proseSegments: string[] = []

  const processProse = (segment: string, isTail: boolean) => {
    const text = streaming && isTail ? segment.replace(PARTIAL_IMAGE, '') : segment
    const outLines: string[] = []
    for (const line of text.split('\n')) {
      const cleaned = cleanProseLine(line, images, seenImages, links, seenLinks)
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

  const body = proseSegments
    .join('')
    .replace(/\n{3,}/g, '\n\n')
    .trim()

  return { body, images, links }
}

/**
 * Maps each shared link URL (normalized) to the id of the first assistant block in `blocks` that attached it.
 * Later turns in the same thread that repeat the same link card (e.g. autonomous PR comment / merge updates)
 * can then omit the duplicate card instead of repeating the same Open Graph banner down the thread.
 */
export function firstLinkCardBlocks(blocks: readonly Block[]): Map<string, string> {
  const first = new Map<string, string>()
  for (const block of blocks) {
    if (block.kind !== 'assistant') continue
    const text = !block.streaming && block.condensed ? block.condensed : block.text
    if (!text.includes(LINK_CARD)) continue
    const { links } = splitAgentResponse(text, block.streaming)
    for (const link of links) {
      const key = normalizeLinkUrl(link.url)
      if (!first.has(key)) first.set(key, block.id)
    }
  }
  return first
}
