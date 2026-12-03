import { SessionImage } from './SessionImage'
import { Component, createContext, createRef, Fragment, memo, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ChevronLeftIcon, ChevronRightIcon, ImageOffIcon, MessageSquareIcon, UsersIcon, CircleAlertIcon, CircleCheckIcon, CircleStopIcon, FoldVerticalIcon, UnfoldVerticalIcon } from 'lucide-react'
import { Link } from '@tanstack/react-router'
import { Button } from '@dorks/ui/button'
import { parseQuestionReply, splitChatMentions, type Block } from '@dorks/shared'
import { Bubble, BubbleContent } from '@dorks/ui/bubble'
import { Markdown, type MarkdownImageProps } from '@dorks/ui/markdown'
import { openContextMenu } from '../lib/contextMenu'
import { HoverActions } from './message-actions/MessageActions'
import { BuildDraftCard, BuildRunCard } from './BuildCards'
import { VerificationCard } from './VerificationCard'
import { SenderName } from './Teammates'
import { REPLY_SOURCE, ReplyContext, ReplyQuote, SelectionReply, useReply, type ReplyHandlers } from './Reply'
import { parseReply, quoteText } from '../lib/reply'
import { ImageLightbox, ImageTrigger, useLightboxImages, type LightboxImage } from './ImageLightbox'
import { CodeBlock, CodeBlockContent } from '@dorks/ui/code-block'
import { INLINE_WIDTH, sizedImage, THUMB_WIDTH } from '../lib/images'
import { Message, MessageContent } from '@dorks/ui/message'
import { isTodoTool, taskSnapshots, toolStep } from '../lib/progress'
import { TaskSnapshots, TodoCard } from './TodoCard'
import { hookLine } from '../lib/hooks'
import { MessageScrollerItem } from '@dorks/ui/message-scroller'
import { LocalRequestCard } from './LocalRequest'
import { MergeRequestCard } from './MergeRequest'
import { InputRequestCard } from './InputRequest'
import { QuestionCard, SendQuestionReply } from './QuestionCard'
import { ShipCard } from './ShipCard'
import { isPreviewShow, PreviewCard, ShownPreviews } from './PreviewCard'
import { workedFor } from '../lib/duration'
import { MarkdownCodeBlock } from './CodeBlockCard'
import { FileLink } from './FileLink'
import { Tip } from './Tip'
import { Trace, TraceCollapsible, TraceCollapsibleContent, TraceCollapsibleTrigger, TraceIcon, TraceLine, TraceTitle } from '@dorks/ui/trace'

type ToolBlock = Extract<Block, { kind: 'tool' }>
type TurnBlock = Extract<Block, { kind: 'turn' }>
type AgentBlock = Exclude<Block, { kind: 'user' }>
type Entry = { kind: 'user'; block: Extract<Block, { kind: 'user' }> } | { kind: 'agent'; id: string; blocks: AgentBlock[] }

/** Markdown images (`![alt](src)`), the way agents and users put images in a message. */
const IMAGE = /!\[([^\]]*)\]\(\s*([^)\s]+)(?:\s+"[^"]*")?\s*\)/g

/** Each block's images, found once per block (and per server's refs): the transcript's list is rebuilt on every update. */
const blockImages = new WeakMap<Map<string, string>, WeakMap<Block, LightboxImage[]>>()

/** Every image in the transcript, in reading order: they share one lightbox, so opening one pages through the chat's images. */
function transcriptImages(blocks: Block[], refs: Map<string, string>): LightboxImage[] {
  let cache = blockImages.get(refs)
  if (!cache) blockImages.set(refs, (cache = new WeakMap()))
  const images: LightboxImage[] = []
  for (const block of blocks) {
    if (block.kind !== 'user' && block.kind !== 'assistant') continue
    let own = cache.get(block)
    if (!own) cache.set(block, (own = imagesIn(block, refs)))
    for (const image of own) images.push(image)
  }
  return images
}

function imagesIn(block: Extract<Block, { kind: 'user' | 'assistant' }>, refs: Map<string, string>): LightboxImage[] {
  const images: LightboxImage[] = []
  let n = 0
  if (block.kind === 'user' && parseQuestionReply(block.text)) return []
  const text = block.kind === 'user' ? parseReply(block.text).body : block.text
  if (!text.includes('![')) return images
  for (const m of text.matchAll(IMAGE)) {
    // A shared or attached image kept on the server can be commented on by its id.
    const imageId = /^dorks-image:([0-9a-f]{32})$/.exec(refs.get(m[2]) ?? m[2])?.[1]
    images.push({ id: `${block.id}:${n++}`, src: m[2], thumb: sizedImage(m[2], THUMB_WIDTH), alt: m[1] || 'Image', caption: m[1] || undefined, ...(imageId ? { imageId } : {}) })
  }
  return images
}

/**
 * A screenshot the agent shared with its `screenshot_share` tool is written `![caption](dorks-image:<id>)`; the bytes live on the
 * server, so the id becomes that server's image URL before the markdown renders.
 */
const SHARED_IMAGE = /\(\s*dorks-image:([0-9a-f]{32})/g
/**
 * Per `imageUrl` (one per server): each resolved URL remembers its id, so a reply to that image can name it to the agent again, and
 * each block resolved once keeps its resolved copy, so a memoized message sees the same block on every render.
 */
const resolved = new WeakMap<(id: string) => string, { refs: Map<string, string>; blocks: WeakMap<Block, Block> }>()
const NO_REFS = new Map<string, string>()
export function resolveSharedImages(blocks: Block[], imageUrl?: (id: string) => string): { blocks: Block[]; refs: Map<string, string> } {
  if (!imageUrl) return { blocks, refs: NO_REFS }
  let cache = resolved.get(imageUrl)
  if (!cache) resolved.set(imageUrl, (cache = { refs: new Map(), blocks: new WeakMap() }))
  const { refs, blocks: done } = cache
  const resolve = (_: string, id: string) => {
    const url = imageUrl(id)
    refs.set(url, `dorks-image:${id}`)
    return `(${url}`
  }
  const resolveIn = (s: string) => s.replace(SHARED_IMAGE, resolve)
  const one = (b: Block): Block => {
    if (b.kind !== 'assistant' && b.kind !== 'user') return b
    // A long final answer's condensed version (yapgate) names the same screenshots, and is the one the chat shows first.
    const condensed = b.kind === 'assistant' ? b.condensed : undefined
    if (!b.text.includes('dorks-image:') && !condensed?.includes('dorks-image:')) return b
    let r = done.get(b)
    if (!r) done.set(b, (r = { ...b, text: resolveIn(b.text), ...(condensed ? { condensed: resolveIn(condensed) } : {}) }))
    return r
  }
  return { blocks: blocks.map(one), refs }
}

/**
 * An image in a message: a thumbnail that opens the transcript's lightbox on it (or a plain image if it is not in the list). In the
 * agent's messages (`large`) it is big enough to read a screenshot without opening it: up to 360px tall, never wider than the column.
 */
function ChatImage(props: { src?: string | Blob; alt?: string; large?: boolean }) {
  const { onReply, refOf } = useReply()
  const { src, alt } = props
  if (!onReply || typeof src !== 'string') return <ChatImageView {...props} />
  // A right click offers Reply, which puts the image in the composer's banner (and, by its id, in front of the agent).
  return (
    <span
      className="inline-block max-w-full align-top"
      onContextMenu={(e) => openContextMenu(e, [{ label: 'Reply', onSelect: () => onReply({ kind: 'image', src, alt: alt || 'Image', ref: src.startsWith('dorks-image:') ? src : refOf?.(src) }) }])}
    >
      <ChatImageView {...props} />
    </span>
  )
}

function ChatImageView({ src, alt, large }: { src?: string | Blob; alt?: string; large?: boolean }) {
  const images = useLightboxImages()
  // A screenshot that no longer loads (deleted, or on a server that is gone) says so instead of showing a broken image.
  // Keyed by source, so a reused view that gets another image tries to load it.
  const [failedSrc, setFailedSrc] = useState<string | Blob>()
  // A hairline drawn inside the edge, so a white screenshot never melts into the page; the layout does not move.
  const size = `${large ? 'max-h-90 max-w-full h-auto w-auto' : 'h-36 w-auto'} outline outline-1 -outline-offset-1 outline-black/10 dark:outline-white/10`
  const index = typeof src === 'string' ? images.findIndex((i) => i.src === src) : -1
  if (src !== undefined && failedSrc === src) return <ImageUnavailable alt={alt} />
  // Shown from the server's smaller copy: the viewer opens the full image.
  const shown = typeof src === 'string' ? sizedImage(src, large ? INLINE_WIDTH : THUMB_WIDTH) : undefined
  if (index < 0) return shown ? <SessionImage src={shown} alt={alt ?? ''} decoding="async" onError={() => setFailedSrc(src)} className={`block ${size} rounded-(--control-radius)`} /> : null
  return (
    <ImageTrigger
      index={index}
      className="my-1 inline-block max-w-full cursor-zoom-in rounded-(--control-radius) align-top outline-none focus-visible:outline-2 focus-visible:outline-ring"
      aria-label={`Open ${alt || 'image'}`}
    >
      {({ imageRef, morphRef }) => (
        <SessionImage
          ref={(node) => {
            imageRef(node)
            morphRef(node)
          }}
          src={shown}
          alt={alt ?? ''}
          decoding="async"
          onError={() => setFailedSrc(src)}
          className={`block ${size} rounded-(--control-radius) bg-surface object-cover`}
        />
      )}
    </ImageTrigger>
  )
}

/** Where an image should be but cannot be shown: its caption, marked as missing, in place of a broken image or a blank space. */
function ImageUnavailable({ alt }: { alt?: string }) {
  return (
    // Plain muted text in the flow of the message, not a box: it reads the same mid-sentence or on a line of its own.
    <span data-testid="image-unavailable" title="This image could not be loaded" className="text-muted-foreground">
      <ImageOffIcon className="mr-1 inline size-[1em] align-[-0.125em]" aria-hidden />
      {alt ? `${alt} (image not available)` : 'Image not available'}
    </span>
  )
}

/** An agent's image, large; a source the browser cannot load (an id the web could not resolve, a bare file name, `file://`) shows as missing. */
function AgentImage({ src, alt }: MarkdownImageProps) {
  if (!LOADABLE.test(src)) return <ImageUnavailable alt={alt} />
  return <ChatImage src={src} alt={alt} large />
}

/** The image sources a message can show: web URLs, same-origin paths, `data:image/`, `blob:`. */
const LOADABLE = /^(?:https?:|blob:|data:image\/|\.{0,2}\/)/i

/**
 * An agent message's markdown: its images large and openable (inline `data:image/…` screenshots too) and its code fences Pierre-drawn
 * (card-on-card). Progress and the PR panel show messages with it too. `streaming` while the text is still arriving. `fileLinks`: the
 * agent wrote it in its box, so a link to a path is one of its files (FileLink); a PR body's relative links are GitHub's, so not there.
 */
export function AgentMarkdown({ children, className, streaming, fileLinks }: { children: string; className?: string; streaming?: boolean; fileLinks?: boolean }) {
  return (
    <Markdown codeBlock={MarkdownCodeBlock} image={AgentImage} fileLink={fileLinks ? FileLink : undefined} isAnimating={streaming} className={className}>
      {children}
    </Markdown>
  )
}

/** User messages and the shown part of the agent's work between them. */
function entries(blocks: Block[]): Entry[] {
  const result: Entry[] = []
  for (const block of blocks) {
    if (block.kind === 'user') {
      result.push({ kind: 'user', block })
    } else {
      const last = result.at(-1)
      if (last?.kind === 'agent') last.blocks.push(block)
      else result.push({ kind: 'agent', id: block.id, blocks: [block] })
    }
  }
  return result
}

/**
 * A React key per agent entry that holds while the entry grows at either end: drawing more of the transcript or loading older pages
 * moves where a long turn starts (and so its `id`), and a new key would mount the whole turn afresh. WebKit (the desktop app) draws
 * a freshly mounted `content-visibility: auto` item at its placeholder size for a frame, so the transcript shrinks under the reader
 * and the view is thrown to the top. `known` maps each block drawn so far to its entry's key, for this transcript.
 */
function entryKeys(list: Entry[], known: Map<string, string>): string[] {
  const used = new Set<string>()
  return list.map((entry) => {
    if (entry.kind === 'user') return entry.block.id
    const kept = entry.blocks.map((b) => known.get(b.id)).find((k) => k !== undefined && !used.has(k))
    const key = kept ?? entry.id
    used.add(key)
    for (const b of entry.blocks) known.set(b.id, key)
    return key
  })
}

/** What a tool did, as a verb and a countable noun: "ran" + "command", or a whole phrase when it has no count. */
function toolAction(name: string): { verb: string; one: string; many: string } {
  const mcp = /^mcp__[^_]+(?:_[^_]+)*?__(.+)$/.exec(name)
  switch (name) {
    case 'Bash':
      return { verb: 'ran', one: 'a command', many: 'commands' }
    case 'Read':
      return { verb: 'read', one: 'a file', many: 'files' }
    case 'Write':
      return { verb: 'wrote', one: 'a file', many: 'files' }
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit':
      return { verb: 'edited', one: 'a file', many: 'files' }
    case 'Grep':
    case 'Glob':
      return { verb: 'searched', one: 'the code', many: 'the code' }
    case 'WebSearch':
      return { verb: 'searched', one: 'the web', many: 'the web' }
    case 'WebFetch':
      return { verb: 'fetched', one: 'a page', many: 'pages' }
    case 'Task':
    case 'Agent':
      return { verb: 'ran', one: 'an agent', many: 'agents' }
    case 'TodoWrite':
    case 'TaskCreate':
    case 'TaskUpdate':
      return { verb: 'updated', one: 'the plan', many: 'the plan' }
    case 'mcp__dorks__preview_show':
      return { verb: 'opened', one: 'a preview', many: 'previews' }
    default: {
      const tool = (mcp?.[1] ?? name).replace(/[_-]+/g, ' ')
      return { verb: 'used', one: tool, many: tool }
    }
  }
}

/** "Ran 3 commands, read 2 files, edited a file": a run of tool calls in the order each kind first appeared. */
export function toolGroupTitle(tools: { name: string }[]): string {
  const counts = new Map<string, { verb: string; one: string; many: string; n: number }>()
  for (const { name } of tools) {
    const a = toolAction(name)
    const key = `${a.verb} ${a.many}`
    const seen = counts.get(key)
    if (seen) seen.n++
    else counts.set(key, { ...a, n: 1 })
  }
  const phrases = [...counts.values()].map(({ verb, one, many, n }) => `${verb} ${n === 1 ? one : one === many ? many : `${n} ${many}`}`)
  const text = phrases.join(', ')
  return text.charAt(0).toUpperCase() + text.slice(1)
}

/**
 * A run of tool calls between the agent's messages: one plain line that counts them ("Ran 2 commands, read a file"), its failures
 * after it. The calls themselves live in Progress: with `onOpen` the line is a button, a chevron after it, that opens Progress on
 * them. Where there is no Progress (a narrow window, a worker in a dork's panel) the line unfolds in place to each call and its
 * output instead. It shimmers while one of them runs.
 */
function ToolLine({ tools, onOpen }: { tools: ToolBlock[]; onOpen?: (keys: string[]) => void }) {
  const running = tools.some((t) => t.status === 'running')
  const failed = tools.filter((t) => t.status === 'error').length
  const title = toolGroupTitle(tools)
  const line = (
    // Dim and at the messages' 14px: a pointer over it lifts it a little, never to the full black of the agent's words. Not
    // selectable: copying across the thread picks up only what the agent said.
    <TraceLine status={running ? 'running' : undefined} className="text-(length:--text-message) select-none in-[button:hover]:text-foreground/65">
      <TraceTitle>{title}</TraceTitle>
      {failed > 0 && <span className="shrink-0 text-destructive">{failed === tools.length && failed === 1 ? 'failed' : `${failed} failed`}</span>}
      {onOpen && <ChevronRightIcon aria-hidden className="-ml-1 size-3.5 shrink-0" />}
    </TraceLine>
  )
  return (
    // `my-1.5`: 18px from the text around it (the turn's 12px gap plus 6px), a step more than a paragraph break, so the tool line
    // reads as its own beat. Every line and card in a turn takes the same `my-1.5`, so they all sit the same distance from the text.
    <Trace data-testid="tool-steps" className="my-1.5">
      {onOpen ? (
        <button type="button" aria-label={`${title}: show in Progress`} onClick={() => onOpen(tools.map((t) => t.id))}>
          {line}
        </button>
      ) : (
        <TraceCollapsible>
          <TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
          <TraceCollapsibleContent>
            <div className="flex flex-col gap-2 pt-2">
              {tools.map((tool) => (
                <ToolCall key={tool.id} block={tool} />
              ))}
            </div>
          </TraceCollapsibleContent>
        </TraceCollapsible>
      )}
    </Trace>
  )
}

/** One call, unfolded under its line where Progress is not at hand: "Ran pnpm test" and its output. */
function ToolCall({ block }: { block: ToolBlock }) {
  const { kind, verb } = toolStep(block.name, block.status)
  const title = kind === 'other' ? `${verb} ${toolAction(block.name).one}${block.summary ? `: ${block.summary}` : ''}` : `${verb} ${block.summary}`
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className={`truncate text-sm ${block.status === 'error' ? 'text-destructive' : 'text-muted-foreground'}`} title={title}>
        {title}
      </span>
      {block.preview && (
        <CodeBlock size="sm" variant={block.status === 'error' ? 'destructive' : 'default'}>
          <CodeBlockContent wrap className="max-h-64">
            {block.preview}
          </CodeBlockContent>
        </CodeBlock>
      )}
    </div>
  )
}

// Match TraceCollapsibleContent so both controls move the transcript at the same pace.
const ANSWER_TRANSITION_MS = 200
const ANSWER_PULSE_MS = 320
export const PauseAnswerFollow = createContext<(() => void) | undefined>(undefined)

type AnswerRewriteProps = { id: string; rewritten: boolean; full?: boolean; children: ReactNode }

/** Measure the displayed answer before React replaces its markdown. Mounting history skips the transition. */
class AnswerRewrite extends Component<AnswerRewriteProps> {
  private element = createRef<HTMLDivElement>()
  private animations: Animation[] = []

  getSnapshotBeforeUpdate(previous: AnswerRewriteProps): number | null {
    const { rewritten, full } = this.props
    const swapped = rewritten && (previous.rewritten ? previous.full !== full : !full)
    if (!swapped || document.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches) return null
    const answer = this.element.current
    const viewport = answer?.closest('[data-slot="message-scroller-viewport"]')
    if (!answer || !viewport || answer.checkVisibility?.({ contentVisibilityAuto: true, visibilityProperty: true }) === false) return null
    const before = answer.getBoundingClientRect()
    const clip = viewport.getBoundingClientRect()
    return before.bottom > Math.max(0, clip.top) && before.top < Math.min(window.innerHeight, clip.bottom) ? before.height : null
  }

  componentDidUpdate(previous: AnswerRewriteProps, _state: unknown, before: number | null) {
    if (previous.rewritten === this.props.rewritten && previous.full === this.props.full) return
    this.cancelAnimations()
    const answer = this.element.current
    if (before === null || !answer) return
    const after = answer.getBoundingClientRect().height
    if (before !== after) {
      this.animations.push(
        answer.animate(
          [
            { height: `${before}px`, overflow: 'clip' },
            { height: `${after}px`, overflow: 'clip' },
          ],
          { duration: ANSWER_TRANSITION_MS, easing: 'cubic-bezier(0.4, 0, 0.2, 1)' },
        ),
      )
    }
    const markdown = answer.querySelector('[data-slot="markdown"]')
    if (!markdown) return
    this.animations.push(
      markdown.animate([{ opacity: 0.4 }, { opacity: 1, offset: 0.65 }, { opacity: 1 }], {
        duration: ANSWER_TRANSITION_MS,
        easing: 'ease-out',
      }),
    )
    const prose = markdown.querySelectorAll('p, li, h1, h2, h3, h4, h5, h6')
    for (const [index, line] of Array.from(prose).slice(0, 8).entries()) {
      this.animations.push(
        line.animate([{ color: 'var(--link)' }, {}], {
          delay: index * 10,
          duration: ANSWER_PULSE_MS - index * 10,
          easing: 'ease',
        }),
      )
    }
  }

  componentWillUnmount() {
    this.cancelAnimations()
  }

  private cancelAnimations() {
    for (const animation of this.animations) animation.cancel()
    this.animations = []
  }

  render() {
    return (
      <div ref={this.element} data-transcript-anchor={this.props.id} className="min-w-0">
        {this.props.children}
      </div>
    )
  }
}

/**
 * One of the agent's messages: unbubbled markdown with its hover toolbar once it has finished streaming. Every message can be copied
 * and replied to; only a final answer is rated. A long final answer the bridge condensed (yapgate, `condensed`) shows that version
 * first, with a line under it that swaps in the agent's full text and back.
 */
function AgentText({ block }: { block: Extract<AgentBlock, { kind: 'assistant' }> }) {
  const { onReply } = useReply()
  const group = useContext(GroupAnswerLength)
  const [ownFull, setFull] = useState(false)
  const full = group ? group.full : ownFull
  const condensed = !block.streaming && block.condensed ? block.condensed : undefined
  const text = condensed && !full ? condensed : block.text
  // The conversation reads at 14px (`text-message`): the agent's replies, the user's bubbles, the tool lines and the status line under them.
  const markdown = (
    <AgentMarkdown className="text-message" streaming={block.streaming} fileLinks>
      {text}
    </AgentMarkdown>
  )
  if (block.streaming)
    return (
      <AnswerRewrite id={block.id} rewritten={false}>
        {markdown}
      </AnswerRewrite>
    )
  return (
    <AnswerRewrite id={block.id} rewritten={Boolean(condensed)} full={full}>
      <HoverActions text={text} sentAt={block.at ? new Date(block.at) : undefined} rate={block.final} onReply={onReply && (() => onReply({ kind: 'text', text: quoteText(text.replace(IMAGE, '')) }))}>
        {markdown}
      </HoverActions>
      {condensed && !group && (
        <Trace data-testid="answer-length" className="mt-1.5">
          <AnswerLengthToggle full={full} onToggle={() => setFull(!full)} />
        </Trace>
      )}
    </AnswerRewrite>
  )
}

/** Swaps a condensed final answer for the agent's full text and back. */
function AnswerLengthToggle({ full, onToggle }: { full: boolean; onToggle: () => void }) {
  const pauseFollow = useContext(PauseAnswerFollow)
  return (
    <button
      type="button"
      aria-expanded={full}
      onClick={() => {
        pauseFollow?.()
        onToggle()
      }}
    >
      <TraceLine className="text-(length:--text-message) select-none in-[button:hover]:text-foreground/65">
        <TraceTitle>{full ? 'Show short answer' : 'Show full answer'}</TraceTitle>
        <ChevronRightIcon aria-hidden className={`-ml-1 size-3.5 shrink-0 transition-transform motion-reduce:transition-none ${full ? '-rotate-90' : 'rotate-90'}`} />
      </TraceLine>
    </button>
  )
}

/**
 * Set by a work group around its answers: whether they show the agent's full text. The group's "Worked for" line holds the one
 * switch, so a condensed answer has no line of its own under it there.
 */
const GroupAnswerLength = createContext<{ full: boolean } | undefined>(undefined)

/** The tool calls in a row from `start`: to-do calls with to-do calls, the rest with the rest (the agent's messages split both). */
function toolRun(blocks: AgentBlock[], start: number): ToolBlock[] {
  const todo = isTodoTool((blocks[start] as ToolBlock).name)
  const run: ToolBlock[] = [blocks[start] as ToolBlock]
  for (let j = start + 1; blocks[j]?.kind === 'tool' && isTodoTool((blocks[j] as ToolBlock).name) === todo; j++) run.push(blocks[j] as ToolBlock)
  return run
}

/**
 * The dorks tools whose call already has its own row in the thread (the request on the owner's computer, the secure input form):
 * their tool line would say the same thing again ("Used local run"). They stay in Progress.
 */
const OWN_ROW_TOOLS = /^mcp__dorks__(local_run|local_read|local_computer|local_wait|input_request|input_wait|pr_merge_request)$/

/** Machine calls whose card says it (`BuildDraftCard`): hidden from the tool line once they worked and the card is there. */
const CARD_TOOLS: Record<string, AgentBlock['kind']> = { mcp__dorks__machine_submit: 'build', mcp__dorks__ask_user: 'question' }

/**
 * A run of tool calls: a run of to-do calls is one card, in place, showing the list as they left it; any other run of calls is one
 * line, without the calls that have their own row (`OWN_ROW_TOOLS`) or card (`hasCard`). A dev server the agent showed is the page
 * itself under the line, with a button that opens it; in a folded work group (`previews` off) it is one of the group's cards instead.
 */
function toolRunContent(run: ToolBlock[], hasCard: (t: ToolBlock) => boolean, onOpenSteps: ((keys: string[]) => void) | undefined, previews: boolean): ReactNode[] {
  const first = run[0]!
  const tools = run.filter((t) => !OWN_ROW_TOOLS.test(t.name) && !hasCard(t))
  const content: ReactNode[] = []
  if (isTodoTool(first.name)) content.push(<TodoCard key={first.id} id={first.id} />)
  else if (tools.length) content.push(<ToolLine key={first.id} tools={tools} onOpen={onOpenSteps} />)
  if (previews) for (const t of run) if (isPreviewShow(t.name) && t.status === 'ok') content.push(<PreviewCard key={`${t.id}:preview`} input={t.input} />)
  return content
}

function agentContent(blocks: AgentBlock[], onOpenSteps?: (keys: string[]) => void, { previews = true }: { previews?: boolean } = {}): ReactNode[] {
  const content: ReactNode[] = []
  const cards = new Set(blocks.map((b) => b.kind))
  const hasCard = (t: ToolBlock) => t.status === 'ok' && CARD_TOOLS[t.name] !== undefined && cards.has(CARD_TOOLS[t.name])
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i]
    if (block.kind === 'tool') {
      const run = toolRun(blocks, i)
      i += run.length - 1
      content.push(...toolRunContent(run, hasCard, onOpenSteps, previews))
    } else if (block.kind === 'assistant') {
      // Assistant text is unbubbled markdown, as in the AI Elements chat pattern. No streaming caret: the markdown is a block, so it
      // fell on a line of its own, and the status line below already says the agent is working.
      content.push(<AgentText key={block.id} block={block} />)
    } else if (block.kind === 'build') {
      // A machine change the agent submitted, with a short diff; then each build run of the session as a card of its steps.
      content.push(
        <Waiting key={block.id} id={block.id}>
          <BuildDraftCard block={block} />
        </Waiting>,
      )
    } else if (block.kind === 'buildRun') {
      // An image build the agent started itself (a rebuild of the approved machine); a trial is only its tool row, "Used machine run".
      if (block.run.kind === 'image') content.push(<BuildRunCard key={block.id} block={block} />)
    } else if (block.kind === 'verificationRun') {
      // A Verification A/B run (verification_run): its steps live, then the verdict and the check.
      content.push(<VerificationCard key={block.id} block={block} />)
    } else if (block.kind === 'local') {
      // The agent asked to use the owner's computer (docs/local-access.md): the session's one access card, then a line per command.
      content.push(
        <Waiting key={block.id} id={block.id}>
          <LocalRequestCard block={block} />
        </Waiting>,
      )
    } else if (block.kind === 'merge') {
      // The agent asked the owner to merge one of its PRs: Merge / Not now while it waits, then one line.
      content.push(
        <Waiting key={block.id} id={block.id}>
          <MergeRequestCard block={block} />
        </Waiting>,
      )
    } else if (block.kind === 'input') {
      // The agent asked for values it uses without reading them (docs/secure-inputs.md): a form while it waits, then one line.
      content.push(
        <Waiting key={block.id} id={block.id}>
          <InputRequestCard block={block} />
        </Waiting>,
      )
    } else if (block.kind === 'question') {
      content.push(
        <Waiting key={block.id} id={block.id}>
          <QuestionCard block={block} />
        </Waiting>,
      )
    } else if (block.kind === 'ship') {
      // What a merged PR set off (docs/shipping.md): CI on the base, migrations, deploys, as the server follows them.
      content.push(<ShipCard key={block.id} block={block} />)
    } else if (block.kind === 'crew') {
      content.push(<CrewCard key={block.id} block={block} />)
    } else if (block.kind === 'notice') {
      content.push(<Notice key={block.id} block={block} className="my-1.5" />)
    }
  }
  return content
}

/** A card that can be what the agent waits on the owner for: tagged, so the Needs action pill (`AttentionPill`) can find it. */
function Waiting({ id, children }: { id: string; children: ReactNode }) {
  return (
    <div data-block-id={id} className="min-w-0">
      {children}
    </div>
  )
}

/** A notice; an autonomy event (a PR comment, CI, the agent's PR opened) says what happened in a few words, with the digest on hover. */
function Notice({ block, className }: { block: Extract<Block, { kind: 'notice' }>; className?: string }) {
  const line = block.hook ? hookLine(block.hook) : undefined
  const error = block.level === 'error'
  const Icon = line?.icon ?? (error ? CircleAlertIcon : CircleCheckIcon)
  return (
    <Trace role={error ? 'alert' : 'status'} data-testid={line ? 'hook' : undefined} className={className}>
      <TraceLine status={error ? 'error' : undefined} title={line ? block.text : undefined}>
        <TraceIcon>
          <Icon />
        </TraceIcon>
        <TraceTitle>{line?.title ?? block.text}</TraceTitle>
      </TraceLine>
    </Trace>
  )
}

type Turn = { blocks: AgentBlock[]; end?: TurnBlock }

/** A turn's blocks, in order, with the `turn` marker that ended it (none while it is still running). */
function turns(blocks: AgentBlock[]): Turn[] {
  const out: Turn[] = [{ blocks: [] }]
  for (const block of blocks) {
    if (block.kind === 'turn') {
      out[out.length - 1].end = block
      out.push({ blocks: [] })
    } else out[out.length - 1].blocks.push(block)
  }
  return out.filter((t) => t.blocks.length > 0 || t.end?.outcome === 'stopped')
}

/**
 * One turn, in the order it happened: every message the agent wrote, the tool calls between them (a run of calls is one line that
 * opens them in Progress), notices and machine drafts. The agent's thinking never reaches the transcript. Shown as it is while it
 * runs, and in an entry that `workGroup` does not fold (a stopped turn's, or one stored before turns had outcomes).
 */
function TurnContent({ blocks, end, onOpenSteps }: { blocks: AgentBlock[]; end?: TurnBlock; onOpenSteps?: (keys: string[]) => void }) {
  return (
    <>
      {agentContent(blocks, onOpenSteps)}
      {end?.outcome === 'stopped' && (
        <Trace role="status" data-testid="turn-stopped" className="my-1.5">
          <TraceLine>
            <TraceIcon>
              <CircleStopIcon />
            </TraceIcon>
            <TraceTitle>Stopped after {workedFor(end.durationMs)}</TraceTitle>
          </TraceLine>
        </Trace>
      )}
    </>
  )
}

/** A card the agent still waits on the owner for (the same test as `attentionBlock`): it stays in view when its turn folds. */
function waitsOnOwner(block: AgentBlock): boolean {
  if (block.kind === 'local' || block.kind === 'input' || block.kind === 'merge' || block.kind === 'question') return block.status === 'pending'
  return block.kind === 'build' && block.approved === null && !block.withdrawn
}

/**
 * What a group's work left the user to look at, as a card: what a merged PR set off, a Verification run, an image build, a machine
 * change or merge request the owner already answered, a preview the agent showed. A folded group shows them under its answers.
 */
function resultCard(block: AgentBlock): string | undefined {
  switch (block.kind) {
    case 'ship':
      return 'Ship'
    case 'verificationRun':
      return 'Verification'
    case 'buildRun':
      return block.run.kind === 'image' ? 'Machine build' : undefined
    case 'build':
      return waitsOnOwner(block) ? undefined : 'Machine change'
    case 'merge':
      return waitsOnOwner(block) ? undefined : 'Merge request'
    case 'tool':
      if (!isPreviewShow(block.name) || block.status !== 'ok') return undefined
      return typeof block.input?.title === 'string' && block.input.title ? `Preview: ${block.input.title}` : 'Preview'
    default:
      return undefined
  }
}

/**
 * A work group's cards, one at a time, under its answers: the latest first, with the others a step away, so a turn that opened a
 * preview, ran a verification and shipped reads as its answer and one card, not a wall of them.
 */
function CardDeck({ cards: all, onOpenSteps }: { cards: AgentBlock[]; onOpenSteps?: (keys: string[]) => void }) {
  const [chosen, setChosen] = useState<string>()
  // A preview the session no longer lists has no card (`PreviewCard` draws nothing): no page for it either.
  const { servers } = useContext(ShownPreviews)
  const cards = all.filter((b) => b.kind !== 'tool' || servers.some((s) => s.port !== undefined && s.port === b.input?.port))
  const found = cards.findIndex((b) => b.id === chosen)
  const index = found < 0 ? cards.length - 1 : found
  const card = cards[index]
  if (!card) return null
  const go = (i: number) => setChosen(cards[i]?.id)
  const view = card.kind === 'tool' ? <PreviewCard input={card.input} /> : agentContent([card], onOpenSteps)
  if (cards.length === 1) return <div data-testid="card-deck">{view}</div>
  return (
    <section data-testid="card-deck" aria-label="Cards from this work" className="flex min-w-0 flex-col gap-1">
      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span className="min-w-0 truncate">{resultCard(card)}</span>
        <div className="flex shrink-0 items-center">
          <Button type="button" size="icon-xs" variant="ghost" aria-label="Previous card" disabled={index === 0} onClick={() => go(index - 1)}>
            <ChevronLeftIcon aria-hidden />
          </Button>
          <span className="sr-only" aria-live="polite">
            Card {index + 1} of {cards.length}
          </span>
          <span aria-hidden className="flex items-center">
            {cards.map((b, i) => (
              <button key={b.id} type="button" tabIndex={-1} title={resultCard(b)} className="grid size-6 cursor-pointer place-items-center" onClick={() => go(i)}>
                <span data-current={i === index} className="size-1.5 rounded-full bg-muted-foreground/40 data-[current=true]:bg-foreground" />
              </button>
            ))}
          </span>
          <Button type="button" size="icon-xs" variant="ghost" aria-label="Next card" disabled={index === cards.length - 1} onClick={() => go(index + 1)}>
            <ChevronRightIcon aria-hidden />
          </Button>
        </div>
      </div>
      {/* Keyed by card, so a card's own state (an open diff, a scrolled log) stays its own. */}
      <div key={card.id} className="min-w-0">
        {view}
      </div>
    </section>
  )
}

/** One turn of a work group: its work, and its final answer with whatever came after it (none for work a user message cut into). */
type WorkPart = { work: AgentBlock[]; answer: AgentBlock[] }

/** The earliest time a block of `blocks` carries, if any does. */
function firstAt(blocks: AgentBlock[]): number | undefined {
  const times = blocks.flatMap((b) => ('at' in b && b.at !== undefined ? [b.at] : []))
  return times.length ? Math.min(...times) : undefined
}

/**
 * The agent's work between two user messages as one group: every turn it ran there (the one the message started, and those PR events
 * started after it), each split at its final answer. `startAt` is when the user message before the entry was sent, `steeredAt` when
 * the one after it was, if any. A user message sent while the agent works (a steer) ends the group in front of it there and then:
 * the turn goes on after the message, in the next group. The time is the agent's working time in this group only: a turn that
 * began before the message in front counts from the message, and the gaps between turns do not count. Work still running is `live`,
 * shown under the group as it happens. Nothing folds in an entry with a stopped turn or one stored before turns had outcomes; nor
 * a lone answer, which has no work to fold.
 */
function workGroup(list: Turn[], startAt?: number, steeredAt?: number): { parts: WorkPart[]; durationMs: number; live?: AgentBlock[] } | undefined {
  const last = list.at(-1)
  const tail = last && !last.end ? last.blocks : undefined
  const ended = tail ? list.slice(0, -1) : list
  if (ended.some((t) => !t.end?.outcome || t.end.outcome === 'stopped')) return undefined
  const parts: WorkPart[] = []
  let durationMs = 0
  ended.forEach(({ blocks, end }, i) => {
    const at = blocks.findIndex((b) => b.id === end!.finalId)
    parts.push(at < 0 ? { work: blocks, answer: [] } : { work: blocks.slice(0, at), answer: blocks.slice(at) })
    durationMs += i === 0 && startAt !== undefined ? Math.max(0, Math.min(end!.durationMs, end!.at - startAt)) : end!.durationMs
  })
  const steered = tail !== undefined && steeredAt !== undefined && tail.some((b) => b.kind === 'tool' || b.kind === 'assistant')
  if (steered) {
    const from = ended.length ? (firstAt(tail) ?? ended.at(-1)!.end!.at) : (startAt ?? firstAt(tail))
    if (from !== undefined) durationMs += Math.max(0, steeredAt - from)
    parts.push({ work: tail, answer: [] })
  }
  if (!parts.some((p) => p.work.length > 0)) return undefined
  if (!steered && !parts.some((p) => p.answer.length > 0)) return undefined
  return { parts, durationMs, live: steered ? undefined : tail }
}

/** The hairline between a group's "Worked for" line and its answers. */
const AnswerRule = () => <div role="separator" className="border-t border-border" />

/**
 * The work between two user messages, folded to its answers so long chats read as what was asked and what came of it: "Worked for
 * 1m 37s", a hairline, then each turn's final answer (one turn, mostly; more when PR events woke the agent after it). Work a steer cut
 * into folds whole, with no answer under it: the user's message follows. The line unfolds the work in place, in the order it
 * happened, the last answer staying where it is (the tool lines still open Progress). Cards that wait on the owner stay out while the
 * work is folded. What the work left to look at (`resultCard`: a ship, a verification, a preview) is never folded: those cards follow
 * the answers in a deck, one at a time, where a ship keeps updating after the turn.
 */
function WorkGroup({ parts, durationMs, onOpenSteps }: { parts: WorkPart[]; durationMs: number; onOpenSteps?: (keys: string[]) => void }) {
  const pauseFollow = useContext(PauseAnswerFollow)
  const [open, setOpen] = useState(false)
  const [full, setFull] = useState(false)
  const length = useMemo(() => ({ full }), [full])
  const condensed = parts.some((p) => p.answer.some((b) => b.kind === 'assistant' && !b.streaming && b.condensed))
  const answerLengthLabel = full ? 'Show short answer' : 'Show full answer'
  // The cards go to the deck under the answers, open or folded; a preview's tool line stays in the work.
  const cards = parts.flatMap((p) => [...p.work, ...p.answer]).filter((b) => resultCard(b) !== undefined)
  const show = (blocks: AgentBlock[]) =>
    agentContent(
      blocks.filter((b) => b.kind === 'tool' || resultCard(b) === undefined),
      onOpenSteps,
      { previews: false },
    )
  const earlier = parts.slice(0, -1)
  const last = parts.at(-1)!
  const waiting = parts.flatMap((p) => p.work).filter(waitsOnOwner)
  const earlierAnswers = earlier.flatMap((p) => p.answer)
  return (
    <GroupAnswerLength.Provider value={length}>
      <Trace data-testid="turn-worked" className="mt-1.5">
        <TraceCollapsible open={open} onOpenChange={setOpen}>
          {/* A condensed answer's switch shares the line, so the answer below reads to its end with nothing under it. */}
          <div className={`relative flex min-w-0 items-center ${condensed ? 'pr-8' : ''}`}>
            <TraceCollapsibleTrigger>
              {/* Dim at the messages' 14px, like a tool line; not selectable, so copying the thread picks up only what was said. */}
              <TraceLine className="text-(length:--text-message) select-none">
                <TraceTitle>Worked for {workedFor(durationMs)}</TraceTitle>
              </TraceLine>
            </TraceCollapsibleTrigger>
            {condensed && (
              <span data-testid="answer-length" className="absolute inset-y-0 right-0 flex items-center">
                <Tip label={answerLengthLabel}>
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    aria-label={answerLengthLabel}
                    aria-expanded={full}
                    onClick={() => {
                      pauseFollow?.()
                      setFull(!full)
                    }}
                  >
                    {full ? <FoldVerticalIcon aria-hidden /> : <UnfoldVerticalIcon aria-hidden />}
                  </Button>
                </Tip>
              </span>
            )}
          </div>
          {/* The work keeps the turn's own rhythm (MessageContent's 12px gap), full width and in the agent's colours. */}
          {/* The panel clips what overflows it, so it reaches the cards' bleed on each side (`CARD_BLEED`). */}
          <TraceCollapsibleContent
            panelClassName="-mx-[var(--card-bleed,0px)] px-[var(--card-bleed,0px)]"
            className="mt-3 mb-0 ml-0 flex flex-col gap-3 border-l-0 pr-0 pl-0 leading-normal text-foreground"
          >
            {earlier.map((p, i) => (
              <Fragment key={i}>
                {show(p.work)}
                {p.answer.length > 0 && <AnswerRule />}
                {show(p.answer)}
              </Fragment>
            ))}
            {show(last.work)}
          </TraceCollapsibleContent>
        </TraceCollapsible>
      </Trace>
      {!open && waiting.length > 0 && agentContent(waiting, onOpenSteps)}
      {!open && earlierAnswers.length > 0 && (
        <>
          <AnswerRule />
          {show(earlierAnswers)}
        </>
      )}
      {last.answer.length > 0 && (open || earlierAnswers.length === 0) && <AnswerRule />}
      {show(last.answer)}
      {cards.length > 0 && <CardDeck cards={cards} onOpenSteps={onOpenSteps} />}
    </GroupAnswerLength.Provider>
  )
}

/** The same handler on every render (so memoized messages keep theirs), calling the latest one given; `undefined` stays `undefined`. */
function useStableHandler<A extends unknown[], R>(handler: ((...args: A) => R) | undefined): ((...args: A) => R) | undefined {
  const latest = useRef(handler)
  useLayoutEffect(() => {
    latest.current = handler
  })
  const present = handler !== undefined
  return useMemo(() => (present ? (...args: A) => latest.current!(...args) : undefined), [present])
}

/** The previous list while every image in it is the same, so the lightbox context (and every thumbnail reading it) holds still. */
function useStableImages(images: LightboxImage[]): LightboxImage[] {
  const prev = useRef(images)
  const same =
    prev.current.length === images.length &&
    images.every((i, n) => {
      const p = prev.current[n]
      return p.id === i.id && p.src === i.src && p.alt === i.alt && p.caption === i.caption && p.imageId === i.imageId
    })
  useLayoutEffect(() => {
    if (!same) prev.current = images
  })
  return same ? prev.current : images
}

/** A message's text with its chat mentions (`@[title](dork:id)`, the composer's `@` menu) shown as links to those chats. */
function MentionedText({ text }: { text: string }) {
  const parts = splitChatMentions(text)
  if (parts.length === 1 && 'text' in parts[0]!) return text
  return parts.map((p, i) =>
    'text' in p ? (
      p.text
    ) : (
      <Link key={i} to="/dorks" search={{ dork: p.id }} className="font-medium underline-offset-2 hover:underline">
        @{p.title}
      </Link>
    ),
  )
}

/** One user message: its bubble, the images it carries and the reply it quotes. Redrawn only when its block changes. */
const UserEntry = memo(function UserEntry({ block, imageUrl }: { block: Extract<Block, { kind: 'user' }>; imageUrl?: (id: string) => string }) {
  const questionReply = parseQuestionReply(block.text)
  const { reply: quoted, body } = questionReply ? { body: questionReply.body } : parseReply(block.text)
  const text = questionReply ? body : body.replace(IMAGE, '').trim()
  const own = transcriptImages([block], NO_REFS)
  return (
    // A user message gets 12px more air on each side than the transcript's 24px gap, so turns read apart from the agent's work.
    // `pt-10 -mt-7` is that 12px on top plus 28px of paint room for the hover toolbar above the bubble, which the item would
    // otherwise clip. Not a scroll anchor: an anchored message is pinned to the top of the view when sent, and the thread
    // should stay at the bottom with the latest content instead.
    <MessageScrollerItem messageId={block.id} className="-mt-7 pt-10 pb-3">
      <Message align="end">
        <MessageContent className="items-end">
          {/* Who sent it, on a team server (docs/cloud.md): nothing for your own messages. */}
          <SenderName by={block.by} />
          {quoted && <ReplyQuote reply={quoted.kind === 'image' && quoted.ref ? { ...quoted, src: resolveRef(quoted.ref, imageUrl) } : quoted} />}
          {own.length > 0 && (
            <div className="flex flex-wrap justify-end gap-2">
              {own.map((image) => (
                <ChatImage key={image.id} src={image.src} alt={image.alt} />
              ))}
            </div>
          )}
          {text && (
            <HoverActions className="flex w-fit max-w-[80%] flex-col items-end self-end" text={text} sentAt={block.at ? new Date(block.at) : undefined}>
              {/* The wrapper takes the bubble's 80% cap, so it hugs the bubble and the toolbar sits at its corner. */}
              <Bubble align="end" className="max-w-full">
                {/* The composer's grey in light, white in dark (see packages/ui/README.md). `!` beats the bubble variant background. */}
                <BubbleContent className="rounded-[10px]! px-3! py-2! whitespace-pre-wrap bg-user-bubble! text-(length:--text-message)! text-user-bubble-foreground!">
                  <MentionedText text={text} />
                </BubbleContent>
              </Bubble>
            </HoverActions>
          )}
        </MessageContent>
      </Message>
    </MessageScrollerItem>
  )
})

/**
 * The agent's work between two user messages. Redrawn only when one of its blocks changes: while the agent streams, only the newest
 * entry does, however long the transcript. `startAt`: when the user message before it was sent; `steeredAt`: when the one after it
 * was (see `workGroup`). Turns up to a stopped one (or one stored before turns had outcomes) read one by one, as they always did.
 */
const AgentEntry = memo(
  function AgentEntry({ id, blocks, startAt, steeredAt, onOpenSteps }: { id: string; blocks: AgentBlock[]; startAt?: number; steeredAt?: number; onOpenSteps?: (keys: string[]) => void }) {
    const visibleTurns = turns(blocks)
    if (!visibleTurns.length) return null // A page can start with just the end marker of an older turn.
    const cut = visibleTurns.findLastIndex((t) => t.end !== undefined && (!t.end.outcome || t.end.outcome === 'stopped')) + 1
    const group = workGroup(visibleTurns.slice(cut), cut ? undefined : startAt, steeredAt)
    return (
      // `-mt-7 pt-7`: paint room for a first message's hover toolbar, and on both sides for cards that bleed past the column
      // (`CARD_BLEED`), without moving the layout.
      <MessageScrollerItem messageId={id} className="-mx-[var(--card-bleed,0px)] -mt-7 px-[var(--card-bleed,0px)] pt-7">
        <Message {...{ [REPLY_SOURCE]: '' }}>
          <MessageContent className="gap-3">
            {visibleTurns.slice(0, cut).map((turn, i) => {
              const own = turn.end && workGroup([turn], i === 0 ? startAt : undefined)
              return own ? <WorkGroup key={i} {...own} onOpenSteps={onOpenSteps} /> : <TurnContent key={i} blocks={turn.blocks} end={turn.end} onOpenSteps={onOpenSteps} />
            })}
            {group ? (
              <>
                <WorkGroup key="group" parts={group.parts} durationMs={group.durationMs} onOpenSteps={onOpenSteps} />
                {group.live && <TurnContent key="live" blocks={group.live} onOpenSteps={onOpenSteps} />}
              </>
            ) : (
              visibleTurns.slice(cut).map((turn, i) => <TurnContent key={cut + i} blocks={turn.blocks} end={turn.end} onOpenSteps={onOpenSteps} />)
            )}
          </MessageContent>
        </Message>
      </MessageScrollerItem>
    )
  },
  (a, b) =>
    a.id === b.id &&
    a.startAt === b.startAt &&
    a.steeredAt === b.steeredAt &&
    a.onOpenSteps === b.onOpenSteps &&
    a.blocks.length === b.blocks.length &&
    a.blocks.every((block, i) => block === b.blocks[i]),
)

/**
 * The transcript. With `onReply` the agent's words can be replied to: select a passage (a small box on it starts the answer), right
 * click an image or use a final answer's Reply. Each becomes a banner in the composer (a selection's box can also send with ⌘ Enter). A sent reply shows its quote above the bubble.
 */
export function ChatMessages({
  blocks: raw,
  all = raw,
  imageUrl,
  onReply: replyHandler,
  onReplySend: sendHandler,
  onQuestionReply: questionHandler,
  agent,
  onOpenSteps: openSteps,
}: {
  blocks: Block[]
  /**
   * The whole transcript when `blocks` is only its newest part (the drawn window): the lightbox pages through all of its images and
   * a to-do card finds its list in it.
   */
  all?: Block[]
  /** Resolves a shared screenshot's id to its URL. */
  imageUrl?: (id: string) => string
  onReply?: ReplyHandlers['onReply']
  onReplySend?: ReplyHandlers['onSend']
  onQuestionReply?: (message: string) => Promise<void>
  /** The agent's name, for "Reply to Claude". */
  agent?: string
  /** Opens Progress on these tool calls (a tool line was clicked). Without it the lines are plain text. */
  onOpenSteps?: (keys: string[]) => void
}) {
  // Callers pass fresh closures on every render; the messages get stable ones, so only the ones that changed redraw.
  const onReply = useStableHandler(replyHandler)
  const onReplySend = useStableHandler(sendHandler)
  const onQuestionReply = useStableHandler(questionHandler)
  const onOpenSteps = useStableHandler(openSteps)
  // The transcript changes far less often than this renders (the composer, the status clock): walk it only when it changed.
  const { blocks, refs } = useMemo(() => resolveSharedImages(raw, imageUrl), [raw, imageUrl])
  const everything = useMemo(() => (all === raw ? blocks : resolveSharedImages(all, imageUrl).blocks), [all, raw, blocks, imageUrl])
  const images = useStableImages(useMemo(() => transcriptImages(everything, refs), [everything, refs]))
  const snapshots = useTaskSnapshots(all)
  const reply = useMemo<ReplyHandlers>(() => ({ onReply, onSend: onReplySend, agent, refOf: (src) => refs.get(src) }), [onReply, onReplySend, agent, refs])
  const keys = useRef(new Map<string, string>())
  const messages = useMemo(() => {
    const list = entries(blocks)
    const keyOf = entryKeys(list, keys.current)
    // When the user messages around an agent entry were sent: a work group's time runs from the one before, and the one after, sent
    // while the agent worked, ends the group there.
    const sentAt = (entry: Entry | undefined) => (entry?.kind === 'user' ? entry.block.at : undefined)
    return list.map((entry, i) =>
      entry.kind === 'user' ? (
        <UserEntry key={keyOf[i]} block={entry.block} imageUrl={imageUrl} />
      ) : (
        <AgentEntry key={keyOf[i]} id={entry.id} blocks={entry.blocks} startAt={sentAt(list[i - 1])} steeredAt={sentAt(list[i + 1])} onOpenSteps={onOpenSteps} />
      ),
    )
  }, [blocks, imageUrl, onOpenSteps])
  return (
    <ReplyContext.Provider value={reply}>
      <SendQuestionReply.Provider value={onQuestionReply}>
        <TaskSnapshots.Provider value={snapshots}>
          <ImageLightbox images={images} label="Images in this chat">
            {messages}
          </ImageLightbox>
        </TaskSnapshots.Provider>
      </SendQuestionReply.Provider>
      <SelectionReply />
    </ReplyContext.Provider>
  )
}

/** A quoted image's `dorks-image:<id>` as the URL that shows it. */
function resolveRef(ref: string, imageUrl?: (id: string) => string) {
  const id = /^dorks-image:([0-9a-f]{32})$/.exec(ref)?.[1]
  return id && imageUrl ? imageUrl(id) : ref
}

/**
 * A crew report or note (docs/crew.md): one line that names the other session, the whole text folded under it. A worker's report is
 * its final answer, so it can run long; the dork's own answer after it says what it means for the goal.
 */
function CrewCard({ block }: { block: Extract<Block, { kind: 'crew' }> }) {
  const peer = block.peer.title
  const title = block.note ? (block.direction === 'in' ? `Note from ${peer}` : `Note to ${peer}`) : block.direction === 'in' ? `Report from ${peer}` : `Reported to ${peer}`
  return (
    <Trace data-crew={block.note ? 'note' : 'report'} className="my-1.5">
      <TraceCollapsible>
        <TraceCollapsibleTrigger>
          <TraceLine>
            <TraceIcon>{block.note ? <MessageSquareIcon /> : <UsersIcon />}</TraceIcon>
            <TraceTitle>{title}</TraceTitle>
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent>
          <p className="pl-6 text-sm whitespace-pre-wrap text-muted-foreground">{block.text}</p>
          {/* The way to a worker on any width: below lg a dork's details (and their Sessions) are hidden. */}
          <div className="pt-2 pl-6">
            <Button size="sm" variant="outline" nativeButton={false} render={<Link to="/dorks" search={{ dork: block.peer.id }} />}>
              Open session
            </Button>
          </div>
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  )
}

/** Task snapshots change only when the agent changes its list. Keep the card context stable during an unrelated streamed reply. */
function useTaskSnapshots(blocks: Block[]) {
  const previous = useRef<{ tools: (ToolBlock | undefined)[]; snapshots: ReturnType<typeof taskSnapshots> }>(undefined)
  return useMemo(() => {
    const tools: (ToolBlock | undefined)[] = []
    for (const block of blocks) {
      if (block.kind === 'tool' && isTodoTool(block.name)) tools.push(block)
      else if (tools.at(-1)) tools.push(undefined)
    }
    const cached = previous.current
    if (cached?.tools.length === tools.length && cached.tools.every((tool, i) => tool === tools[i])) return cached.snapshots
    const snapshots = taskSnapshots(blocks)
    previous.current = { tools, snapshots }
    return snapshots
  }, [blocks])
}
