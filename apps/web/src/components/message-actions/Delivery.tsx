import { CheckCheckIcon, CheckIcon, Clock3Icon } from 'lucide-react'

/**
 * Where a message you sent has got to, from real acks (EventsFeed): `sending` until the server accepts it, `sent` once it has, `read`
 * once the agent has it in its turn (its row is in the transcript). Shown beside the message's time, never on the bubble.
 */
export type Delivery = 'sending' | 'sent' | 'read'

const LABEL: Record<Delivery, string> = { sending: 'Sending', sent: 'Sent', read: 'Read' }

/** A user block's delivery: a block without `send` is the transcript's own row, so the agent has read it. Failed has none (Not Sent shows). */
export function deliveryOf(send: 'sending' | 'sent' | 'failed' | undefined): Delivery | undefined {
  return send === 'failed' ? undefined : send === 'sending' ? 'sending' : send === 'sent' ? 'sent' : 'read'
}

/** A clock, one check or two, at the size of the time beside it. */
export function DeliveryIcon({ delivery, className }: { delivery: Delivery; className?: string }) {
  const Icon = delivery === 'sending' ? Clock3Icon : delivery === 'sent' ? CheckIcon : CheckCheckIcon
  return (
    <span data-delivery={delivery} role="img" aria-label={LABEL[delivery]} title={LABEL[delivery]} className={className ?? 'inline-flex shrink-0 text-muted-foreground'}>
      <Icon aria-hidden className="size-3.5" strokeWidth={2} />
    </span>
  )
}
