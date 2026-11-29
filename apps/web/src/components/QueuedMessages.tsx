import { useState } from 'react'
import { move } from '@dnd-kit/helpers'
import { KeyboardSensor, PointerSensor } from '@dnd-kit/dom'
import { DragDropProvider } from '@dnd-kit/react'
import { useSortable } from '@dnd-kit/react/sortable'
import { ArrowUpIcon, GripVerticalIcon, XIcon } from 'lucide-react'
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

/** Only the handle starts a drag (pointer or Space), so the row's buttons and text stay plain. */
const SENSORS = [PointerSensor, KeyboardSensor]

/**
 * The order shown: the one just dropped until the server's queue agrees with it (or changes some other way), then the server's.
 * Without it a drop would jump back for the moment the reorder takes to come round.
 */
function useShownOrder(queue: QueuedMessage[]) {
  const ids = queue.map((q) => q.id)
  const key = ids.join('\n')
  const [dropped, setDropped] = useState<{ from: string; order: string[] }>()
  const held = dropped && dropped.from === key && dropped.order.join('\n') !== key
  return [held ? dropped.order : ids, (order: string[]) => setDropped({ from: key, order })] as const
}

/**
 * Messages queued with ⌘ Enter, in the order they go out, as plain rows in the frame above the composer's white box (the reply
 * banner's card is for replies only): each waits for the agent's current turn to end and then goes out as a turn of its own. The
 * grip reorders them (drag, or Space and the arrow keys); the arrow sends one now instead, steering the running turn; the cross
 * takes one out of the queue and back into the composer.
 */
export function QueuedMessages({
  queue,
  onSend,
  onRemove,
  onReorder,
  disabled,
}: {
  queue: QueuedMessage[]
  onSend: (id: string) => void
  onRemove: (item: QueuedMessage) => void
  onReorder: (ids: string[]) => void
  disabled?: boolean
}) {
  const [order, setOrder] = useShownOrder(queue)
  const byId = new Map(queue.map((q) => [q.id, q]))
  return (
    <DragDropProvider
      sensors={SENSORS}
      onDragEnd={(event) => {
        if (event.canceled) return
        const next = move(order, event)
        if (next === order || next.join('\n') === order.join('\n')) return
        setOrder(next)
        onReorder(next)
      }}
    >
      <ol aria-label="Queued messages" data-testid="composer-queue" className="flex w-full min-w-0 flex-col py-1">
        {order.flatMap((id, index) => {
          const q = byId.get(id)
          return q ? [<QueuedRow key={id} q={q} index={index} disabled={disabled} onSend={onSend} onRemove={onRemove} />] : []
        })}
      </ol>
    </DragDropProvider>
  )
}

function QueuedRow({ q, index, disabled, onSend, onRemove }: { q: QueuedMessage; index: number; disabled?: boolean; onSend: (id: string) => void; onRemove: (item: QueuedMessage) => void }) {
  const { ref, handleRef, isDragging } = useSortable({ id: q.id, index, disabled })
  const label = queuedLabel(q.text)
  return (
    <li
      ref={ref}
      data-dragging={isDragging || undefined}
      className="relative flex h-8 w-full min-w-0 items-center gap-1 pr-2 pl-3 text-[13px] text-muted-foreground data-[dragging]:z-10 data-[dragging]:opacity-60"
    >
      <button
        ref={handleRef}
        type="button"
        aria-label={`Reorder ${label}`}
        disabled={disabled}
        className="flex size-5 shrink-0 cursor-grab touch-none items-center justify-center rounded-[6px] text-muted-foreground outline-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring active:cursor-grabbing disabled:cursor-default disabled:opacity-50"
      >
        <GripVerticalIcon aria-hidden className="size-3.5" />
      </button>
      <span title={q.text} className="min-w-0 flex-1 truncate pl-1 text-left text-foreground/80">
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
