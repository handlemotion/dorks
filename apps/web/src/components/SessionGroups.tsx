import type { ReactNode } from 'react'
import type { Dork } from '@dorks/client'
import { ChevronDownIcon } from '@dorks/ui/icons'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@dorks/ui/collapsible'

export type SessionGroup = 'needs' | 'progress' | 'review' | 'failed' | 'done'
export const SESSION_GROUPS: { id: SessionGroup; label: string }[] = [
  { id: 'needs', label: 'Needs you' },
  { id: 'progress', label: 'In progress' },
  { id: 'review', label: 'In review' },
  { id: 'failed', label: 'Failed' },
  { id: 'done', label: 'Done' },
]
const MOVING = new Set(['creating', 'working', 'waking'])

/**
 * Where a session sits in Sessions: waiting on the owner (a secure input, their computer, a merge, a machine change, or the agent's own
 * `status_set` saying it needs them) first, then failed, working, holding an open pull request, and done.
 */
export function sessionGroup(session: Pick<Dork, 'state' | 'needsAttention' | 'prUrl' | 'prState' | 'resizing'>): SessionGroup {
  if (session.needsAttention) return 'needs'
  if (session.state === 'error') return 'failed'
  if (MOVING.has(session.state) || session.resizing) return 'progress'
  if (session.prUrl && session.prState !== 'merged' && session.prState !== 'closed') return 'review'
  return 'done'
}

export function SessionGroupSection({
  id,
  anchor,
  label,
  count,
  open,
  onOpenChange,
  children,
}: {
  id: string
  anchor?: string
  label: string
  count: number
  open: boolean
  onOpenChange: (open: boolean) => void
  children: ReactNode
}) {
  return (
    <Collapsible open={open} onOpenChange={onOpenChange} render={<section id={anchor} aria-label={label} data-group={id} className="flex flex-col gap-0.5" />}>
      <CollapsibleTrigger className="flex h-8 w-full cursor-pointer items-center gap-1.5 rounded-[6px] bg-foreground/[0.04] px-2.5 text-left text-sm outline-none hover:bg-foreground/[0.06] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring">
        <span>{label}</span>
        <span className="text-muted-foreground tabular-nums">{count}</span>
        <ChevronDownIcon aria-hidden className={`size-3.5 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none ${open ? '' : '-rotate-90'}`} />
      </CollapsibleTrigger>
      <CollapsibleContent render={<ul className="flex flex-col gap-0.5" />}>{children}</CollapsibleContent>
    </Collapsible>
  )
}
