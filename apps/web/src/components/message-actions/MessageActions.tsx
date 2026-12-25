import { useEffect, useState, type ReactNode } from 'react'
import { FoldVerticalIcon, UnfoldVerticalIcon } from '@dorks/ui/icons'
import { usePhoneThread } from '../../phone/context'
import { postToHost } from '../../phone/transport'
import { Tip } from '../Tip'
import { DeliveryIcon, type Delivery } from './Delivery'
import { BadIcon, CopiedIcon, CopyIcon, GoodIcon, ReplyIcon } from './icons'

/**
 * Inline actions rendered directly at the end of a final assistant response (Copy, Good/Bad response, short/full switch, Reply, and
 * timestamp), matching traditional AI chat layouts on both desktop and mobile. Non-final messages have no per-message toolbar so text
 * remains cleanly selectable everywhere.
 */

const BUTTON =
  'relative inline-flex cursor-pointer items-center justify-center rounded-(--control-radius) border-0 bg-transparent p-0 text-muted-foreground outline-none hover:bg-foreground/[0.06] hover:text-foreground focus-visible:bg-foreground/[0.06] focus-visible:text-foreground data-[on=true]:bg-foreground/[0.08] data-[on=true]:text-foreground'

/** Joins class names; no merging, so no two of them may set the same property. */
const cn = (...names: (string | false | null | undefined)[]) => names.filter(Boolean).join(' ')

type Vote = 'up' | 'down' | null

// Built once: a formatter is costly to make, and every final response formats its time.
const ABSOLUTE = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })
const CLOCK = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })

function formatAbsolute(date: Date) {
  return ABSOLUTE.format(date)
}

/** "4:17": the clock time alone, short enough to sit beside the actions. The tooltip carries the date. */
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
  trail,
  length,
}: {
  /** What Copy puts on the clipboard. */
  text: string
  /** Shown after the action buttons: the response's clock time. */
  trail?: ReactNode
  /** Show Good / Bad response (the agent's final answers). */
  rate?: boolean
  onCopy?: (text: string) => void
  onVote?: (vote: Vote) => void
  onReply?: () => void
  /** A condensed answer's switch between its short version and the agent's full text. */
  length?: { full: boolean; onToggle: () => void }
}) {
  const phone = usePhoneThread()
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
    if (phone) postToHost({ kind: 'haptic', style: 'light' })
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
    if (phone) postToHost({ kind: 'haptic', style: 'success' })
    onCopy?.(text)
  }

  const reply = () => {
    setReplyN((n) => n + 1)
    if (phone) postToHost({ kind: 'haptic', style: 'selection' })
    onReply?.()
  }

  const btnSize = phone ? 'size-8' : 'size-6'
  const glyph = phone ? 'block size-4' : 'block size-3.5'

  return (
    <div data-testid="message-actions" className="mt-3.5 mb-0 flex items-center gap-0.5 text-muted-foreground">
      <Tip label={copied ? 'Copied' : 'Copy message'}>
        <button type="button" className={cn(BUTTON, btnSize)} aria-label={copied ? 'Copied' : 'Copy message'} onClick={copy}>
          <span className="grid">
            <CopyIcon
              className={cn(
                glyph,
                'origin-[50%_82%] [grid-area:1/1]',
                copied ? 'opacity-0 transition-none' : 'opacity-100 transition-opacity duration-[220ms] ease-[ease] motion-reduce:transition-none',
              )}
            />
            <CopiedIcon
              className={cn(
                glyph,
                'origin-[50%_82%] [grid-area:1/1] text-emerald-600 dark:text-emerald-400',
                copied ? 'opacity-100 transition-none' : 'opacity-0 transition-opacity duration-[220ms] ease-[ease] motion-reduce:transition-none',
              )}
            />
          </span>
        </button>
      </Tip>

      {rate && (
        <>
          <Tip label="Good response">
            <button
              type="button"
              className={cn(BUTTON, btnSize, 'data-[on=true]:text-emerald-600 dark:data-[on=true]:text-emerald-400')}
              data-on={vote === 'up'}
              aria-pressed={vote === 'up'}
              aria-label="Good response"
              onClick={() => choose('up')}
            >
              <GoodIcon key={upN} className={cn(glyph, 'origin-[50%_82%]', vote === 'up' && '[&_path]:fill-current', upN > 0 && 'motion-safe:animate-ma-thumb-up')} />
            </button>
          </Tip>

          <Tip label="Bad response">
            <button
              type="button"
              className={cn(BUTTON, btnSize, 'data-[on=true]:text-destructive')}
              data-on={vote === 'down'}
              aria-pressed={vote === 'down'}
              aria-label="Bad response"
              onClick={() => choose('down')}
            >
              <BadIcon key={downN} className={cn(glyph, 'origin-[50%_18%]', vote === 'down' && '[&_path]:fill-current', downN > 0 && 'motion-safe:animate-ma-thumb-down')} />
            </button>
          </Tip>
        </>
      )}

      {length && (
        <Tip label={length.full ? 'Show short answer' : 'Show full answer'}>
          <button
            type="button"
            data-testid="answer-length"
            className={cn(BUTTON, btnSize)}
            aria-label={length.full ? 'Show short answer' : 'Show full answer'}
            aria-expanded={length.full}
            onClick={length.onToggle}
          >
            {length.full ? <FoldVerticalIcon aria-hidden className={glyph} /> : <UnfoldVerticalIcon aria-hidden className={glyph} />}
          </button>
        </Tip>
      )}

      {onReply && (
        <Tip label="Reply">
          <button type="button" className={cn(BUTTON, btnSize)} aria-label="Reply" onClick={reply}>
            <ReplyIcon key={replyN} className={cn(glyph, 'origin-[50%_82%]')} />
          </button>
        </Tip>
      )}

      {trail && <span className="ml-1.5 flex items-center">{trail}</span>}
    </div>
  )
}

/**
 * Wraps a message. Only final assistant responses (`rate === true`) render the inline Copy / Good / Bad / Reply / timestamp bar
 * right underneath the message; all other messages render cleanly with native text selection and no per-message toolbar.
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
  /** When the message was sent: shown at the end of a final response's action bar, or beside a sent message's delivery icon. */
  sentAt?: Date
  /** A message you sent: where it has got to, shown quietly beside its time. */
  delivery?: Delivery
}) {
  const time = sentAt && (
    <Tip label={formatAbsolute(sentAt)}>
      <time dateTime={sentAt.toISOString()} className="cursor-default text-xs whitespace-nowrap text-muted-foreground tabular-nums">
        {formatClock(sentAt)}
      </time>
    </Tip>
  )
  if (!actions.rate) {
    return (
      <div data-testid="hover-actions" className={cn('group/msg relative min-w-0', className)}>
        {children}
        {delivery && (
          <span className="absolute right-full bottom-2 mr-2 flex items-center gap-1 opacity-0 transition-opacity duration-150 ease-out group-hover/msg:opacity-100 motion-reduce:transition-none">
            {time}
            <DeliveryIcon delivery={delivery} />
          </span>
        )}
      </div>
    )
  }
  return (
    <div data-testid="hover-actions" className={cn('relative min-w-0', className)}>
      {children}
      <MessageActions {...actions} trail={time} />
    </div>
  )
}
