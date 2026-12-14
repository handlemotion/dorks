import { useEffect, useState, type ReactNode } from 'react'
import { FoldVerticalIcon, UnfoldVerticalIcon } from 'lucide-react'
import { usePhoneThread } from '../../phone/context'
import { Tip } from '../Tip'
import { DeliveryIcon, type Delivery } from './Delivery'
import { MessageFocus } from './MessageFocus'
import { BadIcon, CopiedIcon, CopyIcon, GoodIcon, ReplyIcon } from './icons'

/**
 * A message's hover toolbar, ported from aicss's Message Actions (https://www.aicss.dev/components/message-actions): same behaviour,
 * geometry and motion, its CSS module rewritten as Tailwind on the app's tokens. Where the app's rules differ, the rules win: the
 * app's own Tip tooltip, 12px text, 6px controls, no shadow (the hairline border is the reference's, kept on request). Rate (a final
 * answer only), the short/full switch (a condensed answer outside a work group), copy and reply: no reactions, no More menu. `HoverActions` places it on a message, led by its time.
 */

const BUTTON =
  'relative inline-flex size-5 cursor-pointer items-center justify-center rounded-(--control-radius) border-0 bg-transparent p-0 text-muted-foreground outline-none hover:bg-foreground/[0.04] hover:text-foreground focus-visible:bg-foreground/[0.04] focus-visible:text-foreground data-[on=true]:bg-foreground/[0.07] data-[on=true]:text-foreground'

/** Each glyph names its own transform origin (aicss's default is 50% 82%). */
const GLYPH = 'block size-3'

/** Joins class names; no merging, so no two of them may set the same property. */
const cn = (...names: (string | false | null | undefined)[]) => names.filter(Boolean).join(' ')

type Vote = 'up' | 'down' | null

// Built once: a formatter is costly to make, and every message in a long transcript formats its time.
const ABSOLUTE = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })
const CLOCK = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })

function formatAbsolute(date: Date) {
  return ABSOLUTE.format(date)
}

/** "4:17": the clock time alone, short enough to lead the toolbar. The tooltip carries the date. */
function formatClock(date: Date) {
  return CLOCK.formatToParts(date)
    .filter((p) => p.type !== 'dayPeriod')
    .map((p) => p.value)
    .join('')
    .trim()
}

export function MessageActions({
  text,
  rate,
  onCopy,
  onVote,
  onReply,
  lead,
  length,
}: {
  /** What Copy puts on the clipboard. */
  text: string
  /** Shown before the buttons: the message's time. */
  lead?: ReactNode
  /** Show Good / Bad response (the agent's final answers). */
  rate?: boolean
  onCopy?: (text: string) => void
  onVote?: (vote: Vote) => void
  onReply?: () => void
  /** A condensed answer's switch between its short version and the agent's full text. */
  length?: { full: boolean; onToggle: () => void }
}) {
  const [vote, setVote] = useState<Vote>(null)
  const [copied, setCopied] = useState(false)
  const [upN, setUpN] = useState(0)
  const [downN, setDownN] = useState(0)
  const [replyN, setReplyN] = useState(0)
  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 900)
    return () => window.clearTimeout(timer)
  }, [copied])

  const choose = (next: Vote) => {
    const value = vote === next ? null : next
    setVote(value)
    onVote?.(value)
    if (next === 'up') setUpN((n) => n + 1)
    if (next === 'down') setDownN((n) => n + 1)
  }

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
    } catch {
      /* the drawn check still shows */
    }
    setCopied(true)
    onCopy?.(text)
  }

  const reply = () => {
    setReplyN((n) => n + 1)
    onReply?.()
  }

  return (
    <div data-testid="message-actions" className="relative inline-flex items-center gap-0.5 rounded-(--control-radius) border border-border bg-surface p-px">
      {lead && <span className="flex items-center pr-0.5 pl-1.5">{lead}</span>}
      {length && (
        <Tip label={length.full ? 'Show short answer' : 'Show full answer'}>
          <button
            type="button"
            data-testid="answer-length"
            className={BUTTON}
            aria-label={length.full ? 'Show short answer' : 'Show full answer'}
            aria-expanded={length.full}
            onClick={length.onToggle}
          >
            {length.full ? <FoldVerticalIcon aria-hidden className={GLYPH} /> : <UnfoldVerticalIcon aria-hidden className={GLYPH} />}
          </button>
        </Tip>
      )}
      {rate && (
        <>
          <Tip label="Good response">
            <button
              type="button"
              className={cn(BUTTON, 'data-[on=true]:text-emerald-600 dark:data-[on=true]:text-emerald-400')}
              data-on={vote === 'up'}
              aria-pressed={vote === 'up'}
              aria-label="Good response"
              onClick={() => choose('up')}
            >
              <GoodIcon key={upN} className={cn(GLYPH, 'origin-[50%_82%]', upN > 0 && 'motion-safe:animate-ma-thumb-up')} />
            </button>
          </Tip>

          <Tip label="Bad response">
            <button
              type="button"
              className={cn(BUTTON, 'data-[on=true]:text-destructive')}
              data-on={vote === 'down'}
              aria-pressed={vote === 'down'}
              aria-label="Bad response"
              onClick={() => choose('down')}
            >
              <BadIcon key={downN} className={cn(GLYPH, 'origin-[50%_18%]', downN > 0 && 'motion-safe:animate-ma-thumb-down')} />
            </button>
          </Tip>
        </>
      )}

      <Tip label={copied ? 'Copied' : 'Copy message'}>
        <button type="button" className={BUTTON} aria-label={copied ? 'Copied' : 'Copy message'} onClick={copy}>
          <span className="grid">
            <CopyIcon
              className={cn(
                GLYPH,
                'origin-[50%_82%] [grid-area:1/1]',
                copied ? 'opacity-0 transition-none' : 'opacity-100 transition-opacity duration-[220ms] ease-[ease] motion-reduce:transition-none',
              )}
            />
            <CopiedIcon
              drawing={copied}
              className={cn(
                GLYPH,
                'origin-[50%_82%] [grid-area:1/1] text-emerald-600 dark:text-emerald-400',
                copied ? 'opacity-100 transition-none' : 'opacity-0 transition-opacity duration-[220ms] ease-[ease] motion-reduce:transition-none',
              )}
            />
          </span>
        </button>
      </Tip>

      {onReply && (
        <Tip label="Reply">
          <button type="button" className={BUTTON} aria-label="Reply" onClick={reply}>
            <ReplyIcon key={replyN} className={cn(GLYPH, 'origin-[50%_82%]', replyN > 0 && 'ma-play')} />
          </button>
        </Tip>
      )}
    </div>
  )
}

/**
 * A message with its toolbar: hidden until the pointer is over the message or focus is in it, then at its top-right corner, just above
 * it (24px tall, 4px clear of the text), led by the message's clock time. The message's scroller item paints with
 * `content-visibility: auto`, which clips what is pulled outside it, so the items keep room above it (see ChatBlock). In the iPhone app
 * there is no toolbar: a long press opens the message's focus menu instead (MessageFocus).
 */
export function HoverActions({
  children,
  className,
  sentAt,
  delivery,
  ...actions
}: Parameters<typeof MessageActions>[0] & {
  children: ReactNode
  className?: string
  /** When the message was sent: its clock time leads the toolbar. */
  sentAt?: Date
  /** A message you sent: where it has got to, as an icon after its time (only while the toolbar shows). */
  delivery?: Delivery
}) {
  const phone = usePhoneThread()
  if (phone)
    return (
      <MessageFocus className={className} sentAt={sentAt} delivery={delivery} {...actions}>
        {children}
      </MessageFocus>
    )
  const time = sentAt && (
    <Tip label={formatAbsolute(sentAt)}>
      <time dateTime={sentAt.toISOString()} className="cursor-default text-xs whitespace-nowrap text-muted-foreground tabular-nums">
        {formatClock(sentAt)}
      </time>
    </Tip>
  )
  const lead =
    time && delivery ? (
      <span className="flex items-center gap-1">
        {time}
        <DeliveryIcon delivery={delivery} />
      </span>
    ) : (
      time
    )
  return (
    <div data-testid="hover-actions" className={cn('group/msg relative min-w-0', className)}>
      {children}
      {/* The whole rail above the message belongs to it while it shows: the pointer can go up to the toolbar on any path without
          leaving the message. `pb-1`, not a margin, so the 4px gap is part of the rail too. Pointer events only while shown, so it
          never takes hover from the message above. */}
      <div className="pointer-events-none absolute right-0 bottom-full left-0 z-10 flex justify-end pb-1 opacity-0 transition-opacity duration-150 ease-out group-focus-within/msg:pointer-events-auto group-focus-within/msg:opacity-100 group-hover/msg:pointer-events-auto group-hover/msg:opacity-100 motion-reduce:transition-none">
        <MessageActions {...actions} lead={lead} />
      </div>
    </div>
  )
}
