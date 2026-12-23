import { CheckIcon, RepeatIcon } from '@dorks/ui/icons'
import type { Block } from '@dorks/shared'
import { toast } from 'sonner'
import { errorMessage, useDorksClient } from '@dorks/client/react'
import { Button } from '@dorks/ui/button'
import { usePending } from '../lib/pending'

// A routine the dork suggested (docs/automations.md): it never sets one up silently. The card names the routine and when it runs, with
// Add and Dismiss while it waits; then one line of how it ended. Add turns it on (it shows in the dork's Details), Dismiss deletes it.

type RoutineBlock = Extract<Block, { kind: 'routine' }>

const ENDED: Record<Exclude<RoutineBlock['status'], 'pending'>, string> = {
  added: 'Added. It shows in Details.',
  dismissed: 'Dismissed',
  withdrawn: 'Withdrawn by the dork',
}

export function RoutineCard({ block }: { block: RoutineBlock }) {
  const { actions } = useDorksClient()
  const { run, pending } = usePending()
  const decide = (add: boolean) =>
    void run(async () => {
      try {
        await actions.decideRoutine(block.routineId, add)
      } catch (e) {
        toast.error(add ? 'Could not add the routine' : 'Could not dismiss the routine', { description: errorMessage(e) })
      }
    })
  return (
    <div
      role="group"
      aria-label={`Suggested routine: ${block.name}`}
      data-testid="routine-card"
      data-status={block.status}
      className="flex w-80 max-w-[80%] min-w-0 flex-col rounded-[12px] border border-border bg-background px-3.5 pt-2.5 pb-3"
    >
      <p className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        <RepeatIcon aria-hidden className="size-3.5 shrink-0" />
        <span>Suggested routine</span>
      </p>
      <p data-selectable className="mt-1 text-sm font-medium wrap-anywhere">
        {block.name}
      </p>
      <p data-selectable className="text-sm wrap-anywhere text-muted-foreground">
        {block.when.charAt(0).toUpperCase() + block.when.slice(1)}
      </p>
      {block.status === 'pending' ? (
        <div className="mt-2.5 flex flex-wrap gap-1.5">
          <Button size="sm" disabled={pending} onClick={() => decide(true)}>
            Add
          </Button>
          <Button size="sm" variant="ghost" disabled={pending} onClick={() => decide(false)}>
            Dismiss
          </Button>
        </div>
      ) : (
        <p role="status" className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground">
          {block.status === 'added' && <CheckIcon aria-hidden className="size-3.5" />}
          {ENDED[block.status]}
        </p>
      )}
    </div>
  )
}
