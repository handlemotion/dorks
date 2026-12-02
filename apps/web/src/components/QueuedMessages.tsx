import { ArrowUpIcon, XIcon } from 'lucide-react'
import type { QueuedMessage } from '@dorks/client'
import { InputGroupButton } from '@dorks/ui/input-group'
import { parseReply } from '../lib/reply'
import { Tip } from './Tip'

const IMAGE = /!\[[^\]]*\]\(\s*dorks-image:[0-9a-f]{32}\s*\)/g

/** A queued message on one line: what the owner wrote, without the reply's quote, and its images as a count. */
function queuedLabel(text: string) {
  const { body } = parseReply(text)
  const images = body.match(IMAGE)?.length ?? 0
  const words = body.replace(IMAGE, ' ').replace(/\s+/g, ' ').trim()
  const extra = images ? `${images} ${images === 1 ? 'image' : 'images'}` : ''
  return [words, extra && (words ? `+ ${extra}` : extra)].filter(Boolean).join(' ') || 'Message'
}

/**
 * Messages queued with ⌘ Enter, in the order they go out, as plain rows in the frame above the composer's white box (the reply
 * banner's card is for replies only): each waits for the agent's current turn to end and then goes out as a turn of its own. The
 * arrow sends one now instead, steering the running turn; the cross takes one out of the queue and back into the composer.
 */
export function QueuedMessages({ queue, onSend, onRemove, disabled }: { queue: QueuedMessage[]; onSend: (id: string) => void; onRemove: (item: QueuedMessage) => void; disabled?: boolean }) {
  return (
    <ol aria-label="Queued messages" data-testid="composer-queue" className="flex w-full min-w-0 flex-col py-1">
      {queue.map((q) => (
        <QueuedRow key={q.id} q={q} disabled={disabled} onSend={onSend} onRemove={onRemove} />
      ))}
    </ol>
  )
}

function QueuedRow({ q, disabled, onSend, onRemove }: { q: QueuedMessage; disabled?: boolean; onSend: (id: string) => void; onRemove: (item: QueuedMessage) => void }) {
  const label = queuedLabel(q.text)
  return (
    <li className="relative flex h-8 w-full min-w-0 items-center gap-1 pr-2 pl-3 text-[13px] text-muted-foreground">
      <span title={q.text} className="min-w-0 flex-1 truncate text-left text-foreground/80">
        {label}
      </span>
      <Tip label="Send now (steers the current turn)">
        <InputGroupButton
          size="icon-xs"
          variant="ghost"
          aria-label="Send now"
          disabled={disabled}
          onClick={() => onSend(q.id)}
          className="shrink-0 rounded-[6px] text-muted-foreground hover:text-foreground [--control-radius:6px]"
        >
          <ArrowUpIcon />
        </InputGroupButton>
      </Tip>
      <Tip label="Back to the composer">
        <InputGroupButton
          size="icon-xs"
          variant="ghost"
          aria-label="Remove from queue"
          disabled={disabled}
          onClick={() => onRemove(q)}
          className="shrink-0 rounded-[6px] text-muted-foreground hover:text-foreground [--control-radius:6px]"
        >
          <XIcon />
        </InputGroupButton>
      </Tip>
    </li>
  )
}
