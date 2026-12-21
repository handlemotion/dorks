import { SessionImage } from './SessionImage'
import {
  Component,
  createContext,
  createRef,
  Fragment,
  memo,
  useContext,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type HTMLAttributes,
  type SyntheticEvent,
  type ReactNode,
} from 'react'
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  ImageIcon,
  ImageOffIcon,
  MessageSquareIcon,
  UsersIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleStopIcon,
  FoldVerticalIcon,
  UnfoldVerticalIcon,
} from 'lucide-react'
import { Link } from '@tanstack/react-router'
import { Button } from '@dorks/ui/button'
import {
  ARTIFACT_TOOL,
  CARD_TOOL,
  LINK_CARD,
  splitMentions,
  splitReferences,
  toBubbles,
  usageDetail,
  usageLabel,
  WORKER_ATTACHMENT,
  type Block,
  type DorkState,
  type QuestionSubmission,
  type ShipStage,
  type TurnUsage,
} from '@dorks/shared'
import { Bubble, BubbleContent } from '@dorks/ui/bubble'
import { Markdown, type MarkdownImageProps } from '@dorks/ui/markdown'
import { faceSeedOf } from '../lib/faceSeed'
import { screenKind, type ScreenKind, type ScreenOf } from '../lib/screenKind'
import { openContextMenu } from '../lib/contextMenu'
import { deliveryOf } from './message-actions/Delivery'
import { HoverActions } from './message-actions/MessageActions'
import { ForwardedBy, ForwardedTo, LooseReaction, ReactionChip, reactionRoom } from './MessageMarks'
import { BuildDraftCard, BuildRunCard } from './BuildCards'
import { RoutineCard } from './RoutineCard'
import { LatestVerification, latestVerification, VerificationCard } from './VerificationCard'
import { PersonAvatar, useTeamView } from './Teammates'
import { dorkIconState } from './DorkIcon'
import { DorkFace, sentBubble } from './DorkFace'
import { ThreadAvatar, ThreadAvatarContext, type ThreadAvatarOf } from './ThreadAvatar'
import { useOptionalDorksClient } from '@dorks/client/react'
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
import { ApprovalRequestCard } from './ApprovalRequest'
import { InputRequestCard } from './InputRequest'
import { VaultRequestCard } from './VaultRequest'
import { QuestionCard, SendQuestionReply } from './QuestionCard'
import { CardNextMessage, DorkCard, SendCardReply } from './DorkCard'
import { SetupCard, setupCardNeed } from './SetupCard'
import { ArtifactCard } from './ArtifactCard'
import { ShipCard } from './ShipCard'
import { isPreviewShow, PreviewCard, ShownPreviews } from './PreviewCard'
import { workedFor } from '../lib/duration'
import { dayStamp } from '../lib/time'
import { groupWork, waitsOnOwner, type AgentBlock, type WorkPart } from '../lib/chatWork'
import { firstLinkCardBlocks, normalizeLinkUrl, splitAgentResponse } from '../lib/agentResponse'
import { threadSaid } from '../lib/dorkThread'
import { reportRuns, runSummary } from '../lib/reportRuns'
import { MarkdownCodeBlock } from './CodeBlockCard'
import { FileLink } from './FileLink'
import { LinkCard } from './LinkCard'
import { MentionReference, Reference } from './Reference'
import { Tip } from './Tip'
import { Trace, TraceCollapsible, TraceCollapsibleContent, TraceCollapsibleTrigger, TraceDescription, TraceIcon, TraceLine, TraceTitle } from '@dorks/ui/trace'

type ToolBlock = Extract<Block, { kind: 'tool' }>
type UserBlock = Extract<Block, { kind: 'user' }>
type CrewBlock = Extract<Block, { kind: 'crew' }>
/** A message in the chat's thread that is not the agent's work: yours, a teammate's or a coordinator's, or another dork's note. */
type MessageBlock = UserBlock | CrewBlock
type Entry = { kind: 'user'; block: UserBlock } | { kind: 'peer'; block: CrewBlock } | { kind: 'agent'; id: string; blocks: AgentBlock[] }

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
    if (block.kind === 'ship') {
      for (const image of shipImages(block)) images.push(image)
      continue
    }
    if (block.kind !== 'user' && block.kind !== 'assistant') continue
    let own = cache.get(block)
    if (!own) cache.set(block, (own = imagesIn(block, refs)))
    for (const image of own) images.push(image)
  }
  return images
}

/** A ship card's screenshot of the live page, once resolved to a URL (resolveSharedImages), in the transcript's lightbox. */
function shipImages(block: Extract<Block, { kind: 'ship' }>): LightboxImage[] {
  return block.ship.stages.flatMap((s) =>
    s.kind === 'verify' && s.image && LOADABLE.test(s.image)
      ? [{ id: `${block.id}:${s.id}`, src: s.image, thumb: sizedImage(s.image, THUMB_WIDTH), alt: shipShotAlt(s), caption: shipShotAlt(s) }]
      : [],
  )
}

/** What the ship card's screenshot shows, for its alt text and the lightbox caption. */
const shipShotAlt = (s: ShipStage) => `${s.name}: the live page`

function imagesIn(block: Extract<Block, { kind: 'user' | 'assistant' }>, refs: Map<string, string>): LightboxImage[] {
  const images: LightboxImage[] = []
  let n = 0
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
const IMAGE_ID = /^[0-9a-f]{32}$/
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
  const urlOf = (id: string) => {
    const url = imageUrl(id)
    refs.set(url, `dorks-image:${id}`)
    return url
  }
  const resolve = (_: string, id: string) => `(${urlOf(id)}`
  const resolveIn = (s: string) => s.replace(SHARED_IMAGE, resolve)
  const one = (b: Block): Block => {
    // A ship card's verify row carries the agent's screenshot of the live page by id (ship_verify).
    if (b.kind === 'ship') {
      if (!b.ship.stages.some((s) => s.image && IMAGE_ID.test(s.image))) return b
      let r = done.get(b)
      if (!r) {
        const stages = b.ship.stages.map((s) => (s.image && IMAGE_ID.test(s.image) ? { ...s, image: urlOf(s.image) } : s))
        done.set(b, (r = { ...b, ship: { ...b.ship, stages } }))
      }
      return r
    }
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
function ChatImage(props: { src?: string | Blob; alt?: string; large?: boolean; row?: boolean; onRatio?: (ratio: number) => void }) {
  const { onReply, refOf } = useReply()
  const { src, alt } = props
  if (!onReply || typeof src !== 'string') return <ChatImageView {...props} />
  // A right click offers Reply, which puts the image in the composer's banner (and, by its id, in front of the agent).
  return (
    <span
      className={props.row ? ROW_ITEM : 'inline-block max-w-full align-top'}
      onContextMenu={(e) => openContextMenu(e, [{ label: 'Reply', onSelect: () => onReply({ kind: 'image', src, alt: alt || 'Image', ref: src.startsWith('dorks-image:') ? src : refOf?.(src) }) }])}
    >
      <ChatImageView {...props} />
    </span>
  )
}

function ChatImageView({ src, alt, large, row, onRatio }: { src?: string | Blob; alt?: string; large?: boolean; row?: boolean; onRatio?: (ratio: number) => void }) {
  const measure = onRatio && ((e: SyntheticEvent<HTMLImageElement>) => onRatio(e.currentTarget.naturalWidth / e.currentTarget.naturalHeight))
  const images = useLightboxImages()
  // A screenshot that no longer loads (deleted, or on a server that is gone) says so instead of showing a broken image.
  // Keyed by source, so a reused view that gets another image tries to load it.
  const [failedSrc, setFailedSrc] = useState<string | Blob>()
  // A hairline drawn inside the edge, so a white screenshot never melts into the page; the layout does not move.
  const size = `${row ? ROW_IMAGE : large ? 'max-h-90 max-w-full h-auto w-auto' : 'h-36 w-auto'} outline outline-1 -outline-offset-1 outline-black/10 dark:outline-white/10`
  const index = typeof src === 'string' ? images.findIndex((i) => i.src === src) : -1
  if (src !== undefined && failedSrc === src) return <ImageUnavailable alt={alt} />
  // Shown from the server's smaller copy: the viewer opens the full image.
  const shown = typeof src === 'string' ? sizedImage(src, large ? INLINE_WIDTH : THUMB_WIDTH) : undefined
  if (index < 0)
    return shown ? <SessionImage src={shown} alt={alt ?? ''} decoding="async" onLoad={measure} onError={() => setFailedSrc(src)} className={`block ${size} rounded-(--control-radius)`} /> : null
  return (
    <ImageTrigger
      index={index}
      className={`${row ? ROW_ITEM : 'my-1 inline-block max-w-full align-top'} cursor-zoom-in rounded-(--control-radius) outline-none focus-visible:outline-2 focus-visible:outline-ring`}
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
          onLoad={measure}
          onError={() => setFailedSrc(src)}
          className={`block ${size} rounded-(--control-radius) bg-surface object-cover`}
        />
      )}
    </ImageTrigger>
  )
}

/**
 * Several images sent together, laid out like a photo album: each keeps its own shape and every image on a line is the same height,
 * the line exactly as wide as the column (or less, when that would make them taller than `max`). Nothing is cropped and nothing runs
 * past the edge: when one line would make them too short to read (under `min`), the rest go on the next line.
 */
function ImageRow({ images, large, end, ...rest }: { images: { key: string; src: string; alt: string }[]; large?: boolean; end?: boolean } & HTMLAttributes<HTMLDivElement>) {
  const ref = useRef<HTMLDivElement>(null)
  // The column's width, never the lines' own (`contain: inline-size`): a window that narrows shrinks the album with it.
  const [width, setWidth] = useState(0)
  // Each image's width over its height, learnt when it loads; a screenshot's usual shape until then.
  const [ratios, setRatios] = useState<Record<string, number>>({})
  useLayoutEffect(() => {
    const node = ref.current
    if (!node) return
    setWidth(node.clientWidth)
    const observer = new ResizeObserver(([entry]) => setWidth(Math.floor(entry!.contentRect.width)))
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  const lines = albumLines(
    images.map((i) => ratios[i.key] ?? 4 / 3),
    width,
    large ? ALBUM_LARGE : ALBUM,
  )
  return (
    <div {...rest} ref={ref} role="group" aria-label="Images" data-image-row className={`flex w-full min-w-0 flex-col gap-2 [contain:inline-size] ${end ? 'items-end' : 'items-start'}`}>
      {width > 0 &&
        lines.map((line, l) => {
          const shapes = line.items.map((n) => ratios[images[n]!.key] ?? 4 / 3)
          // Each image grows by its shape, so all of them come out the same height at whatever width the line really gets.
          const full = line.height * shapes.reduce((sum, r) => sum + r, 0) + ALBUM_GAP * (line.items.length - 1)
          return (
            <div key={l} className="flex max-w-full gap-2" style={{ width: `min(100%, ${Math.floor(full)}px)` }}>
              {line.items.map((n, i) => {
                const image = images[n]!
                const onRatio = (r: number) => r > 0 && Number.isFinite(r) && r !== ratios[image.key] && setRatios((all) => ({ ...all, [image.key]: r }))
                return (
                  <div key={image.key} className="min-w-0" style={{ flex: `${shapes[i]} 1 0%`, aspectRatio: shapes[i] }}>
                    {large ? <AgentImage src={image.src} alt={image.alt} row onRatio={onRatio} /> : <ChatImage src={image.src} alt={image.alt} row onRatio={onRatio} />}
                  </div>
                )
              })}
            </div>
          )
        })}
    </div>
  )
}
/** The tallest an album line gets and the shortest it may be before the rest wrap, for an owner's attachments and a dork's screenshots. */
const ALBUM = { max: 144, min: 48 }
const ALBUM_LARGE = { max: 240, min: 80 }
/** `gap-2`, between the images of a line and between lines. */
const ALBUM_GAP = 8

/** Splits images (their width over height) into lines that fill `width`, every image on a line the same height. */
export function albumLines(ratios: number[], width: number, { max, min }: { max: number; min: number }, gap = ALBUM_GAP) {
  const lines: { items: number[]; height: number }[] = []
  const fit = (items: number[]) => (width - gap * (items.length - 1)) / items.reduce((sum, n) => sum + ratios[n]!, 0)
  let line: number[] = []
  for (let n = 0; n < ratios.length; n++) {
    if (line.length && fit([...line, n]) < min) {
      lines.push({ items: line, height: Math.min(max, fit(line)) })
      line = []
    }
    line.push(n)
  }
  // A last line that cannot fill the width stays no taller than the line above it, so a leftover image never dwarfs the row.
  if (line.length) lines.push({ items: line, height: Math.min(max, fit(line), lines.at(-1)?.height ?? max) })
  return lines
}

/** The images a message carries, above its bubble: one as it is, several as an album. */
function OwnImages({ images, end }: { images: LightboxImage[]; end?: boolean }) {
  if (images.length === 1) return <ChatImage src={images[0]!.src} alt={images[0]!.alt} />
  return <ImageRow end={end} images={images.map((i) => ({ key: i.id, src: i.src, alt: i.alt }))} />
}
/** One image of an album: it fills the box the album sized to its shape. */
const ROW_ITEM = 'block h-full w-full'
const ROW_IMAGE = 'h-full w-full'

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
function AgentImage({ src, alt, row, onRatio }: MarkdownImageProps & { row?: boolean; onRatio?: (ratio: number) => void }) {
  if (!LOADABLE.test(src)) return <ImageUnavailable alt={alt} />
  return <ChatImage src={src} alt={alt} large row={row} onRatio={onRatio} />
}

/**
 * A screenshot in a worker reply's bottom attachments shelf: uses the exact same card framing and 1.91:1 media aspect ratio as
 * `LinkCard`, so screenshots and shared links sit side by side at the same size instead of creating mismatched blocks. Clicking
 * opens the full, uncropped screenshot in the lightbox; right-clicking offers Reply.
 */
function AttachmentImageCard({ src, alt }: MarkdownImageProps) {
  const { onReply, refOf } = useReply()
  const images = useLightboxImages()
  const [failedSrc, setFailedSrc] = useState<string>()
  const loadable = LOADABLE.test(src) && failedSrc !== src
  const shown = loadable ? sizedImage(src, INLINE_WIDTH) : undefined
  const index = images.findIndex((i) => i.src === src)
  const label = alt?.trim() || 'Screenshot'
  const cardClass =
    'group/image-card flex h-full w-full min-w-0 flex-col overflow-hidden rounded-[12px] border border-border bg-background text-left outline-none transition-colors hover:bg-muted/60 focus-visible:ring-3 focus-visible:ring-ring/30'
  const footer = (
    <span className="flex min-w-0 flex-1 flex-col justify-between gap-0.5 px-3 py-2.5">
      <span className="line-clamp-2 text-sm font-medium text-foreground [overflow-wrap:anywhere]">{label}</span>
      <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        <ImageIcon aria-hidden className="size-3 shrink-0" />
        <span className="truncate">{loadable ? 'Screenshot' : 'Image unavailable'}</span>
      </span>
    </span>
  )
  const media =
    loadable && shown ? (
      <SessionImage src={shown} alt={alt ?? ''} decoding="async" onError={() => setFailedSrc(src)} className="block aspect-[1.91/1] w-full border-b border-border bg-surface object-cover object-top" />
    ) : (
      <span className="flex aspect-[1.91/1] w-full items-center justify-center border-b border-border bg-muted/40 text-muted-foreground">
        <ImageOffIcon aria-hidden className="size-5" />
      </span>
    )
  const onContextMenu = onReply
    ? (e: React.MouseEvent) => openContextMenu(e, [{ label: 'Reply', onSelect: () => onReply({ kind: 'image', src, alt: label, ref: src.startsWith('dorks-image:') ? src : refOf?.(src) }) }])
    : undefined

  if (!loadable || index < 0) {
    return (
      <div data-testid="agent-image" className={cardClass} onContextMenu={onContextMenu}>
        {media}
        {footer}
      </div>
    )
  }

  return (
    <div data-testid="agent-image" className="h-full min-w-0" onContextMenu={onContextMenu}>
      <ImageTrigger index={index} className={`${cardClass} cursor-zoom-in`} aria-label={`Open ${label}`}>
        {({ imageRef, morphRef }) => (
          <>
            <SessionImage
              ref={(node) => {
                imageRef(node)
                morphRef(node)
              }}
              src={shown}
              alt={alt ?? ''}
              decoding="async"
              onError={() => setFailedSrc(src)}
              className="block aspect-[1.91/1] w-full border-b border-border bg-surface object-cover object-top"
            />
            {footer}
          </>
        )}
      </ImageTrigger>
    </div>
  )
}

/** The image sources a message can show: web URLs, same-origin paths, `data:image/`, `blob:`. */
const LOADABLE = /^(?:https?:|blob:|data:image\/|\.{0,2}\/)/i

/**
 * An agent message's markdown: its images large and openable (inline `data:image/…` screenshots too) and its code fences Pierre-drawn
 * (card-on-card), its links and the workers it names inline references (Reference). Progress and the PR panel show messages with it too. `streaming` while the text is still arriving. `fileLinks`: the
 * agent wrote it in its box, so a link to a path is one of its files (FileLink); a PR body's relative links are GitHub's, so not there.
 */
export function AgentMarkdown({ children, className, streaming, fileLinks, cards = true }: { children: string; className?: string; streaming?: boolean; fileLinks?: boolean; cards?: boolean }) {
  return (
    <Markdown
      codeBlock={MarkdownCodeBlock}
      image={AgentImage}
      fileLink={fileLinks ? FileLink : undefined}
      linkCard={cards ? LinkCard : undefined}
      reference={Reference}
      isAnimating={streaming}
      className={className}
    >
      {children}
    </Markdown>
  )
}

/** A note another dork left this chat (docs/crew.md): a message in the thread, like a teammate's. */
const isPeerNote = (block: Block): block is CrewBlock => block.kind === 'crew' && block.note && block.direction === 'in'

/**
 * User messages, other dorks' notes and the shown part of the agent's work between them. `workerNote` (a dork's thread): a note from
 * one of its workers is for the dork, a folded line like its report, so it stays in the turn and can join a run of reports (ReportRun).
 */
function entries(blocks: Block[], workerNote?: (peerId: string) => boolean): Entry[] {
  const result: Entry[] = []
  for (const block of blocks) {
    if (block.kind === 'user') {
      result.push({ kind: 'user', block })
    } else if (isPeerNote(block) && !workerNote?.(block.peer.id)) {
      result.push({ kind: 'peer', block })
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
    // A message sent from here keeps its optimistic row's key once the transcript's own replaces it: the bubble is not drawn again.
    if (entry.kind !== 'agent') return entry.block.kind === 'user' ? (entry.block.key ?? entry.block.id) : entry.block.id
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
const ANSWER_EASING = 'cubic-bezier(0.4, 0, 0.2, 1)'

/** An element's height when it is worth animating: on screen in the transcript, with motion allowed. Otherwise null. */
function heightOnScreen(el: HTMLElement | null): number | null {
  if (!el || document.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches) return null
  const viewport = el.closest('[data-slot="message-scroller-viewport"]')
  if (!viewport || el.checkVisibility?.({ contentVisibilityAuto: true, visibilityProperty: true }) === false) return null
  const box = el.getBoundingClientRect()
  const clip = viewport.getBoundingClientRect()
  return box.bottom > Math.max(0, clip.top) && box.top < Math.min(window.innerHeight, clip.bottom) ? box.height : null
}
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
    return swapped ? heightOnScreen(this.element.current) : null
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
          { duration: ANSWER_TRANSITION_MS, easing: ANSWER_EASING },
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

type AnsweredMorphProps = { waiting: string[]; children: ReactNode }

/**
 * When the owner answers a card (Approve, Merge, a reply), it stops waiting and moves: from above the folded work's answers to the
 * cards under them, and its buttons give way to what the answer set off. The entry eases from its old height to its new one and the
 * card fades in where it landed, at the pace of a rewritten answer, instead of the thread jumping.
 */
class AnsweredMorph extends Component<AnsweredMorphProps> {
  private element = createRef<HTMLDivElement>()
  private animations: Animation[] = []

  private answered(previous: AnsweredMorphProps) {
    return previous.waiting.filter((id) => !this.props.waiting.includes(id))
  }

  getSnapshotBeforeUpdate(previous: AnsweredMorphProps): number | null {
    return this.answered(previous).length ? heightOnScreen(this.element.current) : null
  }

  componentDidUpdate(previous: AnsweredMorphProps, _state: unknown, before: number | null) {
    const entry = this.element.current
    if (before === null || !entry) return
    this.cancelAnimations()
    const after = entry.getBoundingClientRect().height
    if (before !== after)
      this.animations.push(
        entry.animate(
          [
            { height: `${before}px`, overflow: 'clip' },
            { height: `${after}px`, overflow: 'clip' },
          ],
          { duration: ANSWER_TRANSITION_MS, easing: ANSWER_EASING },
        ),
      )
    for (const id of this.answered(previous)) {
      const card = entry.querySelector(`[data-block-id="${CSS.escape(id)}"]`)
      if (card)
        this.animations.push(
          card.animate(
            [
              { opacity: 0, transform: 'translateY(4px)' },
              { opacity: 1, transform: 'none' },
            ],
            { duration: ANSWER_TRANSITION_MS, easing: 'ease-out' },
          ),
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
      <div ref={this.element} className="min-w-0">
        {this.props.children}
      </div>
    )
  }
}

/**
 * Maps each shared link URL (normalized) to the first assistant block in this transcript that attached it, so follow-up turns
 * (e.g. autonomous PR comment or merge updates) do not repeat the same Open Graph card down the thread.
 */
const FirstLinkCard = createContext<ReadonlyMap<string, string> | undefined>(undefined)

/**
 * One of the agent's messages: unbubbled markdown with its hover toolbar once it has finished streaming. Every message can be copied
 * and replied to; only a final answer is rated. A long final answer the bridge condensed (yapgate, `condensed`) shows that version
 * first, with a button in its toolbar that swaps in the agent's full text and back (in a work group, the "Worked for" line holds it).
 * Screenshots and shared link cards are lifted out of the prose into a clean attachments shelf at the bottom, so text never wraps
 * beside an image and cards never interrupt the middle of an answer.
 */
function AgentText({ block }: { block: Extract<AgentBlock, { kind: 'assistant' }> }) {
  const { onReply } = useReply()
  const group = useContext(GroupAnswerLength)
  const pauseFollow = useContext(PauseAnswerFollow)
  const firstLinks = useContext(FirstLinkCard)
  const [ownFull, setFull] = useState(false)
  const full = group ? group.full : ownFull
  const condensed = !block.streaming && block.condensed ? block.condensed : undefined
  const text = condensed && !full ? condensed : block.text
  const { body, images, links } = useMemo(() => splitAgentResponse(text, block.streaming), [text, block.streaming])
  const dedupedLinks = useMemo(() => {
    if (!firstLinks) return links
    const kept = links.filter((l) => {
      const owner = firstLinks.get(normalizeLinkUrl(l.url))
      return !owner || owner === block.id
    })
    return !body && images.length === 0 && kept.length === 0 ? links : kept
  }, [firstLinks, links, block.id, body, images.length])
  const totalAttachments = images.length + dedupedLinks.length
  const hasAttachments = totalAttachments > 0
  // The conversation reads at 14px (`text-message`): the agent's replies, the user's bubbles, the tool lines and the status line under them.
  const content = (
    <div className="min-w-0">
      {body && (
        <AgentMarkdown className="text-message" streaming={block.streaming} fileLinks cards={false}>
          {body}
        </AgentMarkdown>
      )}
      {hasAttachments && (
        <div
          data-testid="agent-attachments"
          className={`grid min-w-0 gap-2.5 [--card-gap:0px] ${totalAttachments > 1 ? 'grid-cols-1 sm:grid-cols-2' : 'max-w-[22rem] grid-cols-1'} ${body ? 'mt-3' : ''}`}
        >
          {images.map((img, i) => (
            <AttachmentImageCard key={`${i}:${img.src}`} src={img.src} alt={img.alt} />
          ))}
          {dedupedLinks.map((link) => (
            <LinkCard key={link.url} url={link.url} text={link.text} className="h-full max-w-none" />
          ))}
        </div>
      )}
    </div>
  )
  if (block.streaming)
    return (
      <AnswerRewrite id={block.id} rewritten={false}>
        {content}
      </AnswerRewrite>
    )
  return (
    <AnswerRewrite id={block.id} rewritten={Boolean(condensed)} full={full}>
      <HoverActions
        text={text}
        sentAt={block.at ? new Date(block.at) : undefined}
        rate={block.final}
        onReply={onReply && (() => onReply({ kind: 'text', text: quoteText(text.replace(IMAGE, '')) }))}
        length={
          condensed && !group
            ? {
                full,
                onToggle: () => {
                  pauseFollow?.()
                  setFull(!full)
                },
              }
            : undefined
        }
      >
        {content}
      </HoverActions>
    </AnswerRewrite>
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
const OWN_ROW_TOOLS = /^mcp__dorks__(local_run|local_read|local_computer|local_wait|input_request|input_wait|vault_use|vault_save|vault_delete|vault_wait|pr_merge_request)$/

/** A card the dork showed (`card_show`), drawn from the call itself in either look; a call the bridge refused showed nothing. */
const isCardTool = (b: AgentBlock): b is ToolBlock => b.kind === 'tool' && b.name === CARD_TOOL && b.status !== 'error'

/** A document or table a pi dork's brain saved (`artifact_save`): its card, drawn from the event the brain writes. */
const isArtifactTool = (b: AgentBlock): b is ToolBlock => b.kind === 'tool' && b.name === ARTIFACT_TOOL

/** The owner's next message, for a card in this turn to read the action taken from (a crew note is not the owner's). */
const ownerText = (next: MessageBlock | undefined) => (next && !('peer' in next) && !next.from ? next.text : undefined)

/** Machine calls whose card says it (`BuildDraftCard`): hidden from the tool line once they worked and the card is there. */
const CARD_TOOLS: Record<string, AgentBlock['kind']> = { mcp__dorks__machine_submit: 'build', mcp__dorks__ask_user: 'question' }

/**
 * A run of tool calls: a run of to-do calls is one card, in place, showing the list as they left it; any other run of calls is one
 * line, without the calls that have their own row (`OWN_ROW_TOOLS`) or card (`hasCard`). A dev server the agent showed is the page
 * itself under the line, with a button that opens it; in a folded work group (`previews` off) it is one of the group's cards instead.
 */
function toolRunContent(run: ToolBlock[], hasCard: (t: ToolBlock) => boolean, onOpenSteps: ((keys: string[]) => void) | undefined, previews: boolean): ReactNode[] {
  const first = run[0]!
  const tools = run.filter((t) => !OWN_ROW_TOOLS.test(t.name) && !hasCard(t) && !isCardTool(t) && !isArtifactTool(t))
  const content: ReactNode[] = []
  if (isTodoTool(first.name)) content.push(<TodoCard key={first.id} id={first.id} />)
  else if (tools.length) content.push(<ToolLine key={first.id} tools={tools} onOpen={onOpenSteps} />)
  for (const t of run) if (isCardTool(t)) content.push(<DorkCard key={`${t.id}:card`} block={t} />)
  for (const t of run) if (isArtifactTool(t)) content.push(<ArtifactCard key={`${t.id}:artifact`} block={t} />)
  if (previews) for (const t of run) if (isPreviewShow(t.name) && t.status === 'ok') content.push(<PreviewCard key={`${t.id}:preview`} input={t.input} />)
  return content
}

/** The kinds `ownerCard` draws: each waits on the owner until answered. */
const OWNER_CARD_KINDS = new Set<AgentBlock['kind']>(['local', 'routine', 'merge', 'approval', 'input', 'vault', 'question'])

/**
 * A card the agent raised for the owner: its computer (the session's one access card, then a line per command), a routine it
 * suggests (Add / Dismiss), a merge (Merge / Not now), a change to its own setup (docs/self-config.md), secure values (a form), vault items (Allow / Deny), or questions.
 */
function ownerCard(block: AgentBlock): ReactNode {
  switch (block.kind) {
    case 'local':
      return <LocalRequestCard block={block} />
    case 'routine':
      return <RoutineCard block={block} />
    case 'merge':
      return <MergeRequestCard block={block} />
    case 'approval':
      return <ApprovalRequestCard block={block} />
    case 'input':
      return <InputRequestCard block={block} />
    case 'vault':
      return <VaultRequestCard block={block} />
    case 'question':
      return <QuestionCard block={block} />
    default:
      return null
  }
}

export function agentContent(blocks: AgentBlock[], onOpenSteps?: (keys: string[]) => void, { previews = true }: { previews?: boolean } = {}): ReactNode[] {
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
      // A candidate verification: its steps live, then the verdict and the check.
      content.push(<VerificationCard key={block.id} block={block} />)
    } else if (OWNER_CARD_KINDS.has(block.kind)) {
      // What the agent asks the owner for (docs/local-access.md, docs/automations.md, docs/autonomy.md, docs/secure-inputs.md,
      // docs/vault.md, questions): a card while it waits, then one line of how it ended.
      content.push(
        <Waiting key={block.id} id={block.id}>
          {ownerCard(block)}
        </Waiting>,
      )
    } else if (block.kind === 'ship') {
      // What a merged PR set off (docs/shipping.md): CI on the base, migrations, deploys, as the server follows them.
      content.push(<ShipCard key={block.id} block={block} shot={(s) => <ChatImage src={s.image} alt={shipShotAlt(s)} />} />)
    } else if (block.kind === 'crew') {
      content.push(<CrewCard key={block.id} block={block} />)
    } else if (block.kind === 'turn' && block.outcome === 'stopped') {
      content.push(
        <Trace key={block.id} role="status" data-testid="turn-stopped" className="my-1.5">
          <TraceLine>
            <TraceIcon>
              <CircleStopIcon />
            </TraceIcon>
            <TraceTitle>Stopped after {workedFor(block.durationMs)}</TraceTitle>
          </TraceLine>
        </Trace>,
      )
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
    case 'approval':
      return waitsOnOwner(block) ? undefined : 'Setup change'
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

const AnswerRule = () => <div role="separator" className="border-t border-border" />

/** Pending requests stay visible while the work is folded. Result cards stay in the deck, where live updates remain visible. */
function WorkGroup({ parts, durationMs, usage, onOpenSteps }: { parts: WorkPart[]; durationMs: number; usage?: TurnUsage | null; onOpenSteps?: (keys: string[]) => void }) {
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
  // A dork card stays out too: its buttons are the owner's to tap, folded or not.
  const visibleCards = parts.flatMap((p) => p.work).filter((block) => waitsOnOwner(block) || (block.kind === 'question' && block.response) || isCardTool(block))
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
                <TraceTitle title={usage ? usageDetail(usage) : undefined}>
                  Worked for {workedFor(durationMs)}
                  {usage && <span data-testid="turn-usage"> · {usageLabel(usage)}</span>}
                </TraceTitle>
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
          <TraceCollapsibleContent className="mt-3 mb-0 ml-0 flex flex-col gap-3 border-l-0 pr-0 pl-0 leading-normal text-foreground">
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
      {!open && visibleCards.length > 0 && agentContent(visibleCards, onOpenSteps)}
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

/**
 * Set by a dork's message thread (`ChatMessages` with `look="messages"`): user messages sit closer together and every message is a
 * rounded bubble, the way a messages app reads. Off in a coding session's transcript.
 */
const MessagesLook = createContext(false)

/** What a dork's thread keeps in line: only what it asks of the owner (a decision, a login, a merge). Its deploys, builds and checks are its work. */
const IN_LINE = new Set<AgentBlock['kind']>(['build', 'local', 'merge', 'approval', 'input', 'vault', 'question', 'routine'])

/**
 * One row of a dork's message: text in a bubble; or something sent as an attachment, never inside a bubble: an image on its own (a
 * picture is its own message in a messages app), a table or a code block on a card of its own under the words that introduce it, and
 * a link it shared (`link_share`, a link titled `dorks-link`) as its link card. Several images in a row are one row (`images`), laid
 * out side by side. A worker it names (a `dorks-worker:` link) is never a row: it stays in the sentence, as an inline reference.
 */
type MessageRow = { kind: 'text' | 'image' | 'images' | 'table' | 'code' | 'link'; text: string }

/** A fenced code block (```), or one still open at the end of a streaming reply. */
const FENCE = /^[ \t]*(([`~])\2{2,})[^\n]*\n[\s\S]*?(?:^[ \t]*\1\2*[ \t]*$|(?![\s\S]))/m
/** A markdown table: a header row, its `---|---` divider (outer pipes optional) and the rows after it, each a line with a `|`. */
const TABLE = /^[^\n]*\|[^\n]*\n[ \t]*\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)+\|?[ \t]*$(?:\n[^\n]*\|[^\n]*)*/m

/** A link card (@dorks/shared linkCardMarkdown): what a dork attaches with a link. */
const CARD_TITLE = String.raw`[ \t]+"${LINK_CARD}"[ \t]*`
const CARD_LINK = String.raw`\[[^\]\n]*\]\([ \t]*https?:[^)\s]+${CARD_TITLE}\)`
const ATTACHED = new RegExp(CARD_LINK, 'gi')
/** A link card's title inside a sentence: dropped there, so the words stay a plain link and the card sits under the bubble. */
const INLINE_CARD_TITLE = new RegExp(String.raw`(\]\([ \t]*https?:[^)\s]+)${CARD_TITLE}\)`, 'gi')
/** What may stand on an attachment's line beside it: a list marker. */
const LIST_MARKER = /^[ \t]*(?:[-*+]|\d+[.)])?[ \t]*$/
/** Inline code, blanked to the same length: a link written as code is text, not an attachment. */
const blankCode = (line: string) => line.replace(/`[^`\n]*`/g, (code) => ' '.repeat(code.length))

/**
 * Splits text into bubbles and the tables, code blocks and link cards in it, in order. A link card on a line of its own is just its
 * card. One inside a sentence keeps the sentence whole in its bubble (the link as an inline reference) and its card comes right under
 * that line, so a card is never drawn inside a bubble.
 */
function blockRows(text: string, rows: MessageRow[]) {
  const push = (kind: MessageRow['kind'], t: string) => t.trim() && rows.push({ kind, text: kind === 'text' ? t.trim() : t.replace(/^\n+|\s+$/g, '') })
  const words = (t: string) => {
    let held: string[] = []
    const flush = () => {
      push('text', held.join('\n'))
      held = []
    }
    for (const line of t.split('\n')) {
      const found = [...blankCode(line).matchAll(ATTACHED)].map((m) => line.slice(m.index, m.index + m[0].length))
      if (!found.length) {
        held.push(line)
        continue
      }
      const alone = LIST_MARKER.test(blankCode(line).replace(ATTACHED, ''))
      if (!alone) held.push(line.replace(INLINE_CARD_TITLE, '$1)'))
      flush()
      for (const link of found) push('link', link)
    }
    flush()
  }
  let rest = text
  for (;;) {
    const fence = FENCE.exec(rest)
    const table = TABLE.exec(rest)
    const m = fence && (!table || fence.index <= table.index) ? { at: fence.index, s: fence[0], kind: 'code' as const } : table ? { at: table.index, s: table[0], kind: 'table' as const } : null
    if (!m) break
    words(rest.slice(0, m.at))
    push(m.kind, m.s)
    rest = rest.slice(m.at + m.s.length)
  }
  words(rest)
}

/** An image still being written at the end of a streaming reply (`![alt](sr`): held back, so no empty bubble flashes for it. */
const PARTIAL_IMAGE = /!\[[^\]]*(\]\([^)]*)?$/

/** A message's rows: each image (`![alt](src)`), table and code block is its own row; the text around them stays in bubbles. */
export function messageRows(full: string, streaming = false): MessageRow[] {
  const text = streaming ? full.replace(PARTIAL_IMAGE, '') : full
  const rows: MessageRow[] = []
  let at = 0
  for (const m of text.matchAll(new RegExp(IMAGE.source, 'g'))) {
    blockRows(text.slice(at, m.index), rows)
    rows.push({ kind: 'image', text: m[0] })
    at = m.index + m[0].length
  }
  blockRows(text.slice(at), rows)
  return rows
}

/** Images that follow one another in a run, with nothing between them, become one album (ImageRow): side by side, one height per line. */
export function groupImages(rows: MessageRow[]): MessageRow[] {
  const out: MessageRow[] = []
  for (const row of rows) {
    const last = out.at(-1)
    if (row.kind === 'image' && last && (last.kind === 'image' || last.kind === 'images')) out[out.length - 1] = { kind: 'images', text: `${last.text}\n${row.text}` }
    else out.push(row)
  }
  return out
}

/** A dork's text as the messages it sends (@dorks/shared toBubbles, which the cloud brain and its evals split by too). */
export const splitMessage = toBubbles

/** The gap between the rows of a dork's run: one token (`gap-1` on DorkSays), so cards and code blocks drop their own margins (`--card-gap`) and sit as far apart as bubbles.
 * A table or code block a dork sends: its own row under the bubble, never inside it, in the frame markdown gives it, scrolling sideways when it is wide. */
const DORK_ATTACHMENT = 'w-fit max-w-full min-w-0 overflow-x-auto text-foreground [&_.cn-markdown>*]:my-0'

const DORK_BUBBLE = 'w-fit max-w-full min-w-0 rounded-[12px] bg-(--dork-bubble) px-(--bubble-inset) py-2 text-foreground [&_.cn-markdown>*:first-child]:mt-0 [&_.cn-markdown>*:last-child]:mb-0'

/**
 * One thing a dork said, as bubbles on the left: its paragraphs one bubble each when they are short. The last bubble carries the hover
 * toolbar (copy, reply, rate a final answer, and the full text of a condensed one).
 */
function DorkSays({ block, ball }: { block: Extract<AgentBlock, { kind: 'assistant' }>; ball?: boolean }) {
  const { onReply } = useReply()
  const avatar = useContext(ThreadAvatarContext)
  const [full, setFull] = useState(false)
  const condensed = !block.streaming && block.condensed ? block.condensed : undefined
  const text = condensed && !full ? condensed : block.text
  const rows = groupImages(splitMessage(text).flatMap((part) => messageRows(part, block.streaming)))
  if (!rows.length) return null
  // A card or a row of images takes the column's width, as the crew's own cards do; bubbles keep a messages app's 80%.
  const wide = rows.some((row) => row.kind === 'link' || row.kind === 'images')
  // An album sizes its lines to the column, so it needs the column's whole width to measure.
  const album = rows.some((row) => row.kind === 'images')
  return (
    <div className={`relative flex ${album ? 'w-full' : wide ? 'max-w-full' : 'max-w-[80%]'} flex-col items-start gap-1 [--card-gap:0px]`} data-testid="dork-says">
      {/* The ball floats in the rail beside the run's last bubble, bottom to bottom; it takes no room of its own. */}
      {ball && <ThreadAvatar of={avatar} />}
      {rows.map((row, i) => {
        // Each bubble is a place the thread keeps still when older messages arrive above it (SessionChat's useKeepPlace).
        const anchor = { 'data-transcript-anchor': `${block.id}/${i}` }
        // Text is the only row in a bubble, and it draws no cards: an attachment is always a row of its own.
        const markdown = (
          <AgentMarkdown className="text-message" streaming={block.streaming} fileLinks cards={row.kind !== 'text'}>
            {row.text}
          </AgentMarkdown>
        )
        const bubble =
          row.kind === 'images' ? (
            <ImageRow {...anchor} large data-testid="dork-images" images={[...row.text.matchAll(new RegExp(IMAGE.source, 'g'))].map((m, n) => ({ key: String(n), src: m[2]!, alt: m[1]! }))} />
          ) : row.kind === 'image' ? (
            <div {...anchor} className="w-fit max-w-full min-w-0 [&_.cn-markdown>*]:my-0" data-testid="dork-image">
              {markdown}
            </div>
          ) : row.kind === 'link' ? (
            <div {...anchor} className="w-full max-w-[28rem] min-w-0 [&_.cn-markdown]:overflow-visible [&_.cn-markdown>*]:my-0" data-testid="dork-link">
              {markdown}
            </div>
          ) : row.kind === 'table' || row.kind === 'code' ? (
            <div {...anchor} className={DORK_ATTACHMENT} data-testid={`dork-${row.kind}`}>
              {markdown}
            </div>
          ) : (
            <div {...anchor} className={wide ? `${DORK_BUBBLE} max-w-[80%]!` : DORK_BUBBLE}>
              {markdown}
            </div>
          )
        if (block.streaming || i < rows.length - 1) return <Fragment key={i}>{bubble}</Fragment>
        return (
          <HoverActions
            key={i}
            className="flex w-fit max-w-full flex-col items-start"
            text={text}
            sentAt={block.at ? new Date(block.at) : undefined}
            rate={block.final}
            onReply={onReply && (() => onReply({ kind: 'text', text: quoteText(text.replace(IMAGE, '')) }))}
            length={condensed ? { full, onToggle: () => setFull(!full) } : undefined}
          >
            {bubble}
          </HoverActions>
        )
      })}
    </div>
  )
}

export { OpenPullRequest, OpenSession, ReferenceHome } from './Reference'

/** A quiet line in the middle of the thread: a notice, a stopped turn. */
function ThreadNote({ id, error, children }: { id: string; error?: boolean; children: ReactNode }) {
  return (
    <p key={id} role={error ? 'alert' : 'status'} className={`self-center px-2 text-center text-xs ${error ? 'text-destructive' : 'text-muted-foreground'}`}>
      {children}
    </p>
  )
}

/** One block of a dork's turn as it reads in the message thread; `undefined` for its work, which is never shown there. */
function dorkTurnItem(block: AgentBlock, said: Set<string>, ballOn: string | undefined, onOpenSteps?: (keys: string[]) => void): ReactNode | undefined {
  if (block.kind === 'assistant') return said.has(block.id) ? <DorkSays key={block.id} block={block} ball={block.id === ballOn} /> : undefined
  if (IN_LINE.has(block.kind)) return agentContent([block], onOpenSteps)
  // A worker's report is one quiet folded line, never a card, and a run of them is one line too (ReportRun, drawn by DorkTurn). The
  // work the dork handed out draws nothing: the dork names the worker in its own words, as an inline reference that opens it.
  if (block.kind === 'crew') return undefined
  // The dork's own machinery (PR events, CI, hooks) stays out of sight; only a problem is said.
  if (block.kind === 'notice')
    return block.level === 'error' ? (
      <ThreadNote key={block.id} id={block.id} error>
        {block.text}
      </ThreadNote>
    ) : undefined
  if (block.kind === 'turn' && block.outcome === 'stopped')
    return (
      <ThreadNote key={block.id} id={block.id}>
        Stopped after {workedFor(block.durationMs)}
      </ThreadNote>
    )
  if (block.kind === 'tool' && isPreviewShow(block.name) && block.status === 'ok') return <PreviewCard key={`${block.id}:preview`} input={block.input} />
  if (block.kind === 'tool' && block.name === ARTIFACT_TOOL) return <ArtifactCard key={block.id} block={block} />
  // A worker refused for want of Boat or GitHub: the card that connects it (docs/onboarding.md).
  const need = block.kind === 'tool' ? setupCardNeed(block) : undefined
  if (need) return <SetupCard key={block.id} need={need} />
  if (isCardTool(block)) return <DorkCard key={block.id} block={block} />
  return undefined
}

/**
 * A dork's turn in its message thread (docs/modes.md, "Dorks"): only what it said, as bubbles, what it needs from the owner, as
 * cards, and each worker's report as one folded line. Its work (tool calls, narration between them, to-do lists, notices) is never shown: a dork
 * texts like a person.
 */
const DorkTurn = memo(
  function DorkTurn({
    id,
    blocks,
    nextMessage,
    faceless,
    running,
    onOpenSteps,
  }: {
    id: string
    blocks: AgentBlock[]
    startAt?: number
    nextMessage?: MessageBlock
    faceless?: boolean
    /** The dork is still working on this run's last turn: the message it is on is held (lib/dorkThread.ts). */
    running?: boolean
    onOpenSteps?: (keys: string[]) => void
  }) {
    const said = threadSaid(blocks, !!running && !nextMessage)
    const waiting = useMemo(() => blocks.filter(waitsOnOwner).map((b) => b.id), [blocks])
    // One ball per run: beside the last thing the dork said in this turn.
    const ballOn = faceless ? undefined : blocks.findLast((block) => block.kind === 'assistant' && said.has(block.id) && splitMessage(block.text).length > 0)?.id
    const items = reportRuns(
      blocks,
      (block) => (block.kind === 'crew' && block.direction === 'in' ? block : undefined),
      (block) => dorkTurnItem(block, said, ballOn, onOpenSteps),
    ).map((part) => (part.kind === 'run' ? <ReportRun key={part.id} reports={part.reports} /> : part.item))
    if (!items.length) return null
    return (
      <MessageScrollerItem messageId={id} className="-mt-7 pt-7 pl-(--thread-rail)">
        <AnsweredMorph waiting={waiting}>
          <Message {...{ [REPLY_SOURCE]: '' }}>
            <CardNextMessage.Provider value={ownerText(nextMessage)}>
              <MessageContent className="items-start gap-1.5">{items}</MessageContent>
            </CardNextMessage.Provider>
          </Message>
        </AnsweredMorph>
      </MessageScrollerItem>
    )
  },
  (a, b) =>
    a.id === b.id &&
    a.startAt === b.startAt &&
    a.nextMessage === b.nextMessage &&
    a.faceless === b.faceless &&
    a.running === b.running &&
    a.onOpenSteps === b.onOpenSteps &&
    a.blocks.length === b.blocks.length &&
    a.blocks.every((block, i) => block === b.blocks[i]),
)

/** When an entry happened: its message's time, or the first of its blocks that has one. */
function entryAt(entry: Entry): number | undefined {
  if (entry.kind !== 'agent') return entry.block.at
  for (const block of entry.blocks) if ('at' in block && typeof block.at === 'number') return block.at
  return undefined
}

/** A message thread's day and time, centred above the first message after a quiet half hour. */
const QUIET_MS = 30 * 60_000
function TimeDivider({ at, first }: { at: number; first: boolean }) {
  return (
    <p role="separator" className={`self-center ${first ? 'pb-3' : 'py-3'} text-center text-xs text-muted-foreground select-none`} data-testid="time-divider">
      <time dateTime={new Date(at).toISOString()}>{dayStamp(at)}</time>
    </p>
  )
}

/** Whether a user message follows another from the same sender with nothing between: they read as one run of bubbles. */
function isRun(before: Entry | undefined, block: UserBlock): boolean {
  return before?.kind === 'user' && !before.block.from && !block.from && before.block.by?.id === block.by?.id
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

/**
 * A message's text with its mentions (the composer's `@` menu) as inline references: a chat (`@[title](dork:id)`) links to that chat,
 * a pull request or repository (`@[owner/name#12](url)`) is its GitHub reference.
 */
function MentionedText({ text }: { text: string }) {
  return splitMentions(text).flatMap((p, i) =>
    'text' in p ? (
      splitReferences(p.text).map((r, n) => ('text' in r ? r.text : <Reference key={`${i}/${n}`} href={r.url} text={r.url} />))
    ) : 'github' in p ? (
      <MentionReference key={i} github={p.github} />
    ) : (
      <Reference key={i} href={WORKER_ATTACHMENT + p.id} text={p.title} />
    ),
  )
}

/** Your message's row and bubble: in a dork's message thread closer to the others and rounder, like a messages app. */
const OWN_ROW = { messages: '-mt-7 pt-7 pl-(--thread-rail)', transcript: '-mt-7 pt-10 pb-3' }
/** A message sent right after another of yours: 4px from it, as the bubbles of a dork's run, instead of the thread's 12px. */
const OWN_ROW_RUN = '-mt-9 pt-7 pl-(--thread-rail)'
/** In a dork's thread yours are filled with a deep shade of the dork's colour (`sentBubble`), with light text; in a transcript the composer's grey (`!` beats the bubble variant's background). */
const ownRow = (look: keyof typeof OWN_ROW, run?: boolean) => (run && look === 'messages' ? OWN_ROW_RUN : OWN_ROW[look])
const OWN_BUBBLE = {
  messages: 'rounded-[12px]! px-3.5! bg-sent-bubble! text-sent-bubble-foreground!',
  transcript: 'rounded-[10px]! px-3! bg-user-bubble! text-user-bubble-foreground!',
}
/** Your bubbles' fill in a dork's own thread: its colour. A worker's thread (no ball) and the transcript keep the theme's. */
const ownTint = (look: keyof typeof OWN_ROW, avatar?: ThreadAvatarOf): CSSProperties | undefined =>
  look === 'messages' && avatar && !avatar.worker ? ({ '--sent-bubble': sentBubble(avatar.seed) } as CSSProperties) : undefined
const useOwnLook = (): keyof typeof OWN_ROW => (useContext(MessagesLook) ? 'messages' : 'transcript')

/**
 * One user message: its bubble, the images it carries and the reply it quotes. Redrawn only when its block changes. Yours sit on the
 * right on the composer's fill; a teammate's (docs/cloud.md) sits on the left, outlined, under their name; a coordinator's (docs/crew.md)
 * reads as that dork's own messages do, in its grey bubbles beside its face (SessionMessage).
 */
const UserEntry = memo(function UserEntry({ block, imageUrl, run }: { block: Extract<Block, { kind: 'user' }>; imageUrl?: (id: string) => string; run?: boolean }) {
  const { team, identityKnown, isSelf } = useTeamView()
  const look = useOwnLook()
  const tint = ownTint(look, useContext(ThreadAvatarContext))
  const { reply: quoted, body } = parseReply(block.text)
  const text = body.replace(IMAGE, '').trim()
  const own = transcriptImages([block], NO_REFS)
  // Wait for the viewer's identity so their own message cannot flash on the left on a returning transcript. Pending messages and
  // older unattributed ones have no `by`.
  const teammate = team && identityKnown && block.by?.name && block.by.name !== 'Owner' && !isSelf(block.by.id) ? block.by : undefined
  if (block.from || teammate) {
    return (
      <OtherMessage id={block.id} at={block.at} text={text} from={block.from} person={teammate}>
        {quoted && <ReplyQuote reply={quoted.kind === 'image' && quoted.ref ? { ...quoted, src: resolveRef(quoted.ref, imageUrl) } : quoted} />}
        {own.length > 0 && <OwnImages images={own} />}
      </OtherMessage>
    )
  }
  return (
    // A user message gets 12px more air on each side than the transcript's 24px gap, so turns read apart from the agent's work.
    // `pt-10 -mt-7` is that 12px on top plus 28px of paint room for the hover toolbar above the bubble, which the item would
    // otherwise clip. Not a scroll anchor: an anchored message is pinned to the top of the view when sent, and the thread
    // should stay at the bottom with the latest content instead.
    <MessageScrollerItem messageId={block.id} className={ownRow(look, run)}>
      <Message align="end" className={sendLook(block.send)}>
        <MessageContent className="items-end">
          <ForwardedBy forwarded={block.forwarded} />
          {quoted && <ReplyQuote reply={quoted.kind === 'image' && quoted.ref ? { ...quoted, src: resolveRef(quoted.ref, imageUrl) } : quoted} />}
          {own.length > 0 && <OwnImages images={own} end />}
          <LooseReaction emoji={block.reaction} bubble={text} />
          {text && (
            <HoverActions
              className={`relative flex w-fit max-w-[80%] flex-col items-end self-end${reactionRoom(block.reaction)}`}
              text={text}
              sentAt={block.at ? new Date(block.at) : undefined}
              delivery={deliveryOf(block.send)}
            >
              {/* The wrapper takes the bubble's 80% cap, so it hugs the bubble and the toolbar sits at its corner. */}
              <Bubble align="end" className="max-w-full">
                {/* Transcript: the composer's grey in light, white in dark (see packages/ui/README.md). Messages: the dork's colour with light text. */}
                <BubbleContent
                  data-own-bubble
                  data-transcript-anchor={block.id}
                  data-send={block.send}
                  className={`${OWN_BUBBLE[look]} py-2! whitespace-pre-wrap text-(length:--text-message)!`}
                  style={tint}
                >
                  <MentionedText text={text} />
                </BubbleContent>
              </Bubble>
              <ReactionChip emoji={block.reaction} />
            </HoverActions>
          )}
          <ForwardedTo workers={block.forwardedTo} />
          <Failed id={block.id} send={block.send} />
        </MessageContent>
      </Message>
    </MessageScrollerItem>
  )
})

/** Retry and Delete for a message this client could not send (SessionChat gives them; EventsFeed keeps the message). */
export const SendControls = createContext<{ retry: (id: string) => void; discard: (id: string) => void } | undefined>(undefined)

/** A message the server refused or never got fades; every other message looks final however far its sending has got. */
const sendLook = (send?: string) => (send === 'failed' ? 'opacity-60' : undefined)

/** Not Sent, under a failed message only. */
const Failed = ({ id, send }: { id: string; send?: string }) => (send === 'failed' ? <NotSent id={id} /> : null)

/** Under a message the server refused or never got: Not Sent, with Retry (the same message, sent once) and Delete. */
function NotSent({ id }: { id: string }) {
  const controls = useContext(SendControls)
  return (
    <p data-send-state="failed" role="alert" className="flex items-center gap-2 text-xs text-muted-foreground select-none">
      <CircleAlertIcon aria-hidden className="size-3.5 text-destructive" />
      Not Sent
      {controls && (
        <>
          <button type="button" className="font-medium text-foreground hover:underline" onClick={() => controls.retry(id)}>
            Retry
          </button>
          <button type="button" className="font-medium text-foreground hover:underline" onClick={() => controls.discard(id)}>
            Delete
          </button>
        </>
      )}
    </p>
  )
}

/** Another dork's note to this chat (docs/crew.md), as a message from it. */
const PeerEntry = memo(function PeerEntry({ block }: { block: CrewBlock }) {
  return <OtherMessage id={block.id} at={block.at} text={block.text.trim()} from={block.peer} />
})

/**
 * A message from someone else in the thread. A teammate's sits on the left, outlined on the page's own white (a card on a dork's grey
 * details), under their name, so it never reads as yours (right, filled) or as the agent's own words (no bubble). Another session's is
 * SessionMessage.
 */
function OtherMessage({
  id,
  at,
  text,
  from,
  person,
  children,
}: {
  id: string
  at?: number
  text: string
  /** Another dork's or a worker's message (docs/crew.md), or a teammate's (`person`). */
  from?: { id: string; title: string }
  person?: { id: string; name: string }
  children?: ReactNode
}) {
  const messages = useContext(MessagesLook)
  if (from)
    return (
      <SessionMessage id={id} at={at} text={text} from={from}>
        {children}
      </SessionMessage>
    )
  return (
    // The same air and toolbar room as your own messages (UserEntry), and in a dork's thread the same rail.
    <MessageScrollerItem messageId={id} className={messages ? '-mt-7 pt-10 pb-3 pl-(--thread-rail)' : '-mt-7 pt-10 pb-3'} data-testid="other-message">
      <Message>
        <MessageContent className="items-start gap-1.5">
          {person && <PersonSender person={person} />}
          {children}
          {text && (
            <HoverActions className="flex w-fit max-w-[80%] flex-col items-start" text={text} sentAt={at ? new Date(at) : undefined}>
              <Bubble variant="outline" className="max-w-full">
                <BubbleContent className="rounded-[10px]! border-border! bg-background! px-3! py-2! whitespace-pre-wrap text-(length:--text-message)!">
                  <MentionedText text={text} />
                </BubbleContent>
              </Bubble>
            </HoverActions>
          )}
        </MessageContent>
      </Message>
    </MessageScrollerItem>
  )
}

/**
 * A message another session sent this thread (docs/crew.md): a dork's, or a worker's. It reads the way that dork's messages do in its
 * own thread, its grey bubbles with its face in the rail beside the last (DorkSays); a worker wears its face alone, never the ball. In
 * a dork's own thread a worker's note is for the dork, not the owner: one folded line with the worker's face, which opens to the note.
 */
function SessionMessage({ id, at, text, from, children }: { id: string; at?: number; text: string; from: { id: string; title: string }; children?: ReactNode }) {
  const messages = useContext(MessagesLook)
  const { seed, kind } = usePeer(from.id)
  const worker = kind === 'worker'
  if (messages && worker)
    return (
      <MessageScrollerItem messageId={id} className="-mt-7 pt-7 pl-(--thread-rail)" data-testid="worker-note">
        <WorkerNote id={from.id} seed={seed} title={from.title} text={text} />
      </MessageScrollerItem>
    )
  return (
    // The air and toolbar room of a message (OtherMessage), in the rail a dork's thread gives its own bubbles.
    <MessageScrollerItem messageId={id} className="-mt-7 pt-10 pb-3 pl-(--thread-rail)" data-testid="other-message" data-from={worker ? 'worker' : 'dork'}>
      <Message>
        <MessageContent className="items-start gap-1.5">
          <span className="sr-only">{from.title}:</span>
          {children}
          {text && (
            <ThreadAvatarContext.Provider value={{ seed, worker }}>
              <DorkSays block={{ kind: 'assistant', id, text, streaming: false, at }} ball />
            </ThreadAvatarContext.Provider>
          )}
        </MessageContent>
      </Message>
    </MessageScrollerItem>
  )
}

/** A worker's report (its turn's final answer) in its dork's thread: the same folded line as its note, "Report from <worker>". */
function WorkerReport({ block }: { block: CrewBlock }) {
  const { seed } = usePeer(block.peer.id)
  const text = block.text.replace(/^Its turn ended:[^\n]*\n(Final answer:\n)?/, '').trim() || block.text.trim()
  return <WorkerNote id={block.peer.id} seed={seed} title={block.peer.title} text={text} kind={block.note ? 'note' : 'report'} />
}

/**
 * A run of worker reports and notes with nothing between them (lib/reportRuns.ts). One is its own folded line, "Report from <worker>".
 * Two or more are a single folded line: the workers' faces stacked (three, then "+N"), "5 reports from <worker> and <worker>", amber
 * with "1 needs you" while any of them waits on the owner. It opens in place to each report, grouped by worker, each still folded on
 * its text. A report that arrives while it is folded only changes the count: the line keeps its height, so the thread does not move.
 */
function ReportRun({ reports }: { reports: CrewBlock[] }) {
  const ids = useMemo(() => [...new Set(reports.map((r) => r.peer.id))], [reports])
  const asking = usePeerSet(ids, (d) => !!d.needsAttention)
  if (reports.length === 1) return <WorkerReport block={reports[0]!} />
  const { workers, label, needs, needsLabel } = runSummary(reports, asking)
  const amber = needs ? 'text-amber-700 dark:text-amber-300' : undefined
  return (
    <Trace className="px-(--bubble-inset) py-(--turn-gap)" data-crew="reports" data-testid="worker-reports" data-count={reports.length} data-attention={needs ? '' : undefined}>
      <TraceCollapsible>
        <TraceCollapsibleTrigger>
          <TraceLine>
            <span aria-hidden="true" className="flex shrink-0 items-center gap-0.5">
              {workers.slice(0, 3).map((w) => (
                <RunFace key={w.id} id={w.id} />
              ))}
              {workers.length > 3 && <span className="pl-1 text-xs tabular-nums">+{workers.length - 3}</span>}
            </span>
            <TraceTitle className={amber}>{label}</TraceTitle>
            {needsLabel && <TraceDescription className={amber}>{needsLabel}</TraceDescription>}
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent className="flex flex-col gap-3 py-0.5 [--bubble-inset:0px] [--turn-gap:0px]">
          {workers.flatMap((w) => w.reports.map((block) => <WorkerReport key={block.id} block={block} />))}
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  )
}

/** One worker's face in a run's stack: a worker's face is drawn in lines with no fill, so the faces sit shoulder to shoulder. */
function RunFace({ id }: { id: string }) {
  const { seed } = usePeer(id)
  const { state, asks } = useSessionState(id)
  return (
    <span className="flex size-4 items-center justify-center">
      <DorkFace seed={seed} state={dorkIconState((state as DorkState | undefined) ?? 'idle', { attention: asks })} size={16} />
    </span>
  )
}

/**
 * A worker's note or report in its dork's thread: "Note from <worker>" or "Report from <worker>" beside its face, folded; open, the
 * text itself. Amber while the worker waits on the owner (an open question), which the open worker and its sidebar row spell out.
 */
function WorkerNote({ id, seed, title, text, kind = 'note' }: { id: string; seed: string; title: string; text: string; kind?: 'note' | 'report' }) {
  const { state, asks } = useSessionState(id)
  return (
    <Trace className="px-(--bubble-inset) py-(--turn-gap)" data-crew={kind} data-testid={kind === 'report' ? 'worker-report' : 'worker-note'} data-attention={asks ? '' : undefined}>
      <TraceCollapsible>
        <TraceCollapsibleTrigger>
          <TraceLine>
            <TraceIcon>
              <DorkFace seed={seed} state={dorkIconState((state as DorkState | undefined) ?? 'idle', { attention: asks })} size={16} />
            </TraceIcon>
            <TraceTitle className={asks ? 'text-amber-700 dark:text-amber-300' : undefined}>
              {kind === 'report' ? 'Report' : 'Note'} from {title}
            </TraceTitle>
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent>
          <p className="pl-6 text-sm whitespace-pre-wrap text-muted-foreground">{text}</p>
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  )
}

/** A teammate over their message: picture and name. */
function PersonSender({ person }: { person: { id: string; name: string } }) {
  return (
    <span className="inline-flex items-center gap-2 px-0.5 text-sm">
      <PersonAvatar person={person} />
      <span className="font-medium text-foreground">{person.name}</span>
    </span>
  )
}

/** Who another session is, for a screen with no client that knows it (the dev chat demo): its id to a dork or a worker. */
export const PeerKinds = createContext<Readonly<Record<string, ScreenKind>> | undefined>(undefined)

/**
 * What this client knows of another session: the seed of its face and whether it is a dork or a worker (lib/screenKind.ts). One it
 * does not know reads as a dork, so its message still shows.
 */
function usePeer(id: string) {
  const store = useOptionalDorksClient()?.dork(id)
  const read = () => {
    const d = store?.getSnapshot().data
    return d ? `${screenKind(d)}|${d.faceSeed ?? ''}` : undefined
  }
  const snap = useSyncExternalStore(store?.subscribe ?? noSubscribe, read, read)
  const named = useContext(PeerKinds)?.[id]
  const [kind, faceSeed] = snap?.split('|') ?? []
  return { seed: faceSeedOf({ id, faceSeed: faceSeed || undefined }), kind: named ?? (kind as ScreenKind | undefined) }
}

const noSubscribe = () => () => {}

/** Which of these sessions pass `test`, from what this client knows of each; it follows them as they change. */
function usePeerSet(ids: readonly string[], test: (dork: ScreenOf & { needsAttention?: boolean }) => boolean): ReadonlySet<string> {
  const client = useOptionalDorksClient()
  const list = ids.join('\n')
  const subscribe = useCallback(
    (notify: () => void) => {
      const offs = client && list ? list.split('\n').map((id) => client.dork(id).subscribe(notify)) : []
      return () => offs.forEach((off) => off())
    },
    [client, list],
  )
  const read = () => {
    if (!client || !list) return ''
    return list
      .split('\n')
      .filter((id) => {
        const d = client.dork(id).getSnapshot().data
        return !!d && test(d)
      })
      .join('\n')
  }
  const passing = useSyncExternalStore(subscribe, read, read)
  return useMemo(() => new Set(passing ? passing.split('\n') : []), [passing])
}

/** Tells a worker's note from another dork's in this thread (PeerKinds, or what the client knows): `entries` keeps a worker's in the turn. */
function useWorkerNotes(blocks: Block[]): (peerId: string) => boolean {
  const named = useContext(PeerKinds)
  const ids = useMemo(() => [...new Set(blocks.filter(isPeerNote).map((b) => b.peer.id))], [blocks])
  const known = usePeerSet(ids, (d) => screenKind(d) === 'worker')
  return useCallback((id: string) => (named?.[id] ?? (known.has(id) ? 'worker' : 'dork')) === 'worker', [named, known])
}

/** Another session's live state, for its face beside a line that names it. */
function useSessionState(id: string) {
  const store = useOptionalDorksClient()?.dork(id)
  const read = () => store?.getSnapshot().data?.state
  const state = useSyncExternalStore(store?.subscribe ?? noSubscribe, read, read)
  const waits = () => !!store?.getSnapshot().data?.needsAttention
  const asks = useSyncExternalStore(store?.subscribe ?? noSubscribe, waits, waits)
  return { state, asks }
}

/**
 * The agent's work between two user messages. Redrawn only when one of its blocks changes: while the agent streams, only the newest
 * entry does, however long the transcript.
 */
const AgentEntry = memo(
  function AgentEntry({ id, blocks, startAt, nextMessage, onOpenSteps }: { id: string; blocks: AgentBlock[]; startAt?: number; nextMessage?: MessageBlock; onOpenSteps?: (keys: string[]) => void }) {
    const { parts, durationMs, live, usage } = groupWork(blocks, startAt, nextMessage)
    const waiting = useMemo(() => blocks.filter(waitsOnOwner).map((b) => b.id), [blocks])
    if (!parts.length && !live.length) return null
    const hasWork = parts.some((part) => part.work.length > 0)
    return (
      // `-mt-7 pt-7`: paint room for a first message's hover toolbar, without moving the layout.
      <MessageScrollerItem messageId={id} className="-mt-7 pt-7">
        <AnsweredMorph waiting={waiting}>
          <Message {...{ [REPLY_SOURCE]: '' }}>
            <CardNextMessage.Provider value={ownerText(nextMessage)}>
              <MessageContent className="gap-3">
                {hasWork ? (
                  <WorkGroup parts={parts} durationMs={durationMs} usage={usage} onOpenSteps={onOpenSteps} />
                ) : (
                  agentContent(
                    parts.flatMap((part) => part.answer),
                    onOpenSteps,
                  )
                )}
                {agentContent(live, onOpenSteps)}
              </MessageContent>
            </CardNextMessage.Provider>
          </Message>
        </AnsweredMorph>
      </MessageScrollerItem>
    )
  },
  (a, b) =>
    a.id === b.id &&
    a.startAt === b.startAt &&
    a.nextMessage === b.nextMessage &&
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
  onCardReply: cardHandler,
  agent,
  onOpenSteps: openSteps,
  look = 'transcript',
  avatar,
  typing,
}: {
  /** The face this thread's messages carry in the left rail (`look="messages"`). */
  avatar?: ThreadAvatarOf
  /** The typing dots follow the messages (the dork is working): they carry the face, so the last run does not. */
  typing?: boolean
  /** `messages`: a dork's thread, like a messages app (`DorkTurn`): what it said as bubbles, its work one line. */
  look?: 'transcript' | 'messages'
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
  onQuestionReply?: (response: QuestionSubmission) => Promise<void>
  /** Sends a dork card's tapped reply as the owner's message (`DorkCard`). */
  onCardReply?: (text: string) => Promise<unknown>
  /** The agent's name, for "Reply to Claude". */
  agent?: string
  /** Opens Progress on these tool calls (a tool line was clicked). Without it the lines are plain text. */
  onOpenSteps?: (keys: string[]) => void
}) {
  // Callers pass fresh closures on every render; the messages get stable ones, so only the ones that changed redraw.
  const onReply = useStableHandler(replyHandler)
  const onReplySend = useStableHandler(sendHandler)
  const onQuestionReply = useStableHandler(questionHandler)
  const onCardReply = useStableHandler(cardHandler)
  const onOpenSteps = useStableHandler(openSteps)
  // The transcript changes far less often than this renders (the composer, the status clock): walk it only when it changed.
  const { blocks, refs } = useMemo(() => resolveSharedImages(raw, imageUrl), [raw, imageUrl])
  const everything = useMemo(() => (all === raw ? blocks : resolveSharedImages(all, imageUrl).blocks), [all, raw, blocks, imageUrl])
  const images = useStableImages(useMemo(() => transcriptImages(everything, refs), [everything, refs]))
  const snapshots = useTaskSnapshots(all)
  // Over the whole transcript, not the drawn window: a run is past when any newer one exists.
  const latestRun = useMemo(() => latestVerification(all), [all])
  const firstLinkCards = useMemo(() => firstLinkCardBlocks(everything), [everything])
  const reply = useMemo<ReplyHandlers>(() => ({ onReply, onSend: onReplySend, agent, refOf: (src) => refs.get(src) }), [onReply, onReplySend, agent, refs])
  const keys = useRef(new Map<string, string>())
  const workerNote = useWorkerNotes(blocks)
  const messages = useMemo(() => {
    const list = entries(blocks, look === 'messages' ? workerNote : undefined)
    const keyOf = entryKeys(list, keys.current)
    // When the user messages around an agent entry were sent: a work group's time runs from the one before, and the one after, sent
    // while the agent worked, ends the group there.
    const userAt = (index: number): MessageBlock | undefined => {
      const entry = list[index]
      return entry && entry.kind !== 'agent' ? entry.block : undefined
    }
    if (look === 'messages')
      return list.flatMap((entry, i) => {
        const at = entryAt(entry)
        const before = i > 0 ? entryAt(list[i - 1]!) : undefined
        const divider = at !== undefined && (i === 0 || (before !== undefined && at - before > QUIET_MS)) ? <TimeDivider key={`${keyOf[i]}:at`} at={at} first={i === 0} /> : null
        const row =
          entry.kind === 'user' ? (
            <UserEntry key={keyOf[i]} block={entry.block} imageUrl={imageUrl} run={!divider && isRun(list[i - 1], entry.block)} />
          ) : entry.kind === 'peer' ? (
            <PeerEntry key={keyOf[i]} block={entry.block} />
          ) : (
            <DorkTurn
              key={keyOf[i]}
              id={entry.id}
              blocks={entry.blocks}
              startAt={userAt(i - 1)?.at}
              nextMessage={userAt(i + 1)}
              onOpenSteps={onOpenSteps}
              faceless={typing && i === list.length - 1}
              running={typing && i === list.length - 1}
            />
          )
        return divider ? [divider, row] : [row]
      })
    return list.map((entry, i) =>
      entry.kind === 'user' ? (
        <UserEntry key={keyOf[i]} block={entry.block} imageUrl={imageUrl} />
      ) : entry.kind === 'peer' ? (
        <PeerEntry key={keyOf[i]} block={entry.block} />
      ) : (
        <AgentEntry key={keyOf[i]} id={entry.id} blocks={entry.blocks} startAt={userAt(i - 1)?.at} nextMessage={userAt(i + 1)} onOpenSteps={onOpenSteps} />
      ),
    )
  }, [blocks, imageUrl, onOpenSteps, look, typing, workerNote])
  return (
    <MessagesLook.Provider value={look === 'messages'}>
      <ThreadAvatarContext.Provider value={avatar}>
        <ReplyContext.Provider value={reply}>
          <SendQuestionReply.Provider value={onQuestionReply}>
            <SendCardReply.Provider value={onCardReply}>
              <TaskSnapshots.Provider value={snapshots}>
                <LatestVerification.Provider value={latestRun}>
                  <FirstLinkCard.Provider value={firstLinkCards}>
                    <ImageLightbox images={images} label="Images in this chat">
                      {messages}
                    </ImageLightbox>
                  </FirstLinkCard.Provider>
                </LatestVerification.Provider>
              </TaskSnapshots.Provider>
            </SendCardReply.Provider>
          </SendQuestionReply.Provider>
          <SelectionReply />
        </ReplyContext.Provider>
      </ThreadAvatarContext.Provider>
    </MessagesLook.Provider>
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
  // A note received is a message of its own (PeerEntry); one sent stays a line in the agent's work.
  const title = block.note ? `Note to ${peer}` : block.direction === 'in' ? `Report from ${peer}` : `Reported to ${peer}`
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
              Open worker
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
