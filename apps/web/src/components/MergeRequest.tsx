import { useContext } from 'react'
import { CircleSlashIcon, GitMergeIcon, RefreshCwIcon, TriangleAlertIcon } from 'lucide-react'
import type { Block } from '@dorks/shared'
import { useDorksClient } from '@dorks/client/react'
import { Button } from '@dorks/ui/button'
import { Trace, TraceIcon, TraceLine, TraceTitle } from '@dorks/ui/trace'
import { usePending } from '../lib/pending'
import { LocalAccessContext } from './LocalRequest'
import { CARD_BLEED } from './ShipCard'

// The agent asks the owner to merge one of its PRs (docs/autonomy.md, "Asking to merge"). While it waits, one row: the PR, its title,
// Not now / Merge. Merge merges the commit the agent asked about, so a later push is never merged unseen. Once answered,
// one line in the thread.

type MergeBlock = Extract<Block, { kind: 'merge' }>

const label = (b: MergeBlock) => `${b.repo}#${b.number}`

export function MergeRequestCard({ block }: { block: MergeBlock }) {
  if (block.status === 'pending') return <MergePrompt block={block} />
  const title =
    block.status === 'merged'
      ? `Merged ${label(block)}`
      : block.status === 'queued'
        ? `Handed ${label(block)} to GitHub to merge`
        : block.status === 'declined'
          ? `You chose not to merge ${label(block)}`
          : block.status === 'replaced'
            ? `Asked again to merge ${label(block)} at a newer commit`
            : `Could not merge ${label(block)}${block.reason ? `: ${block.reason}` : ''}`
  const icon = block.status === 'declined' ? <CircleSlashIcon /> : block.status === 'failed' ? <TriangleAlertIcon /> : block.status === 'replaced' ? <RefreshCwIcon /> : <GitMergeIcon />
  return (
    <Trace data-testid="merge-request" data-status={block.status} className="my-1.5">
      <TraceLine role="status" status={block.status === 'failed' ? 'error' : undefined} className="text-(length:--text-message)" title={block.title}>
        <TraceIcon>{icon}</TraceIcon>
        <TraceTitle>{title}</TraceTitle>
      </TraceLine>
    </Trace>
  )
}

function MergePrompt({ block }: { block: MergeBlock }) {
  const ctx = useContext(LocalAccessContext)
  const agent = ctx?.agent ?? 'The agent'
  const { actions } = useDorksClient()
  const { run, pending, error } = usePending()
  const answer = (merge: boolean) => ctx && void run(() => actions.decideMerge(ctx.dorkId, block.requestId, { merge }))
  // One row on the surface fill, edged like the thread's other cards: the merge icon, the PR and its title, then Not now / Merge. The agent's note
  // (usually what it just said above) and the commit it asked about are in the row's tooltip.
  const tip = [`${agent} wants to merge ${label(block)} at ${block.sha.slice(0, 7)}`, block.note].filter(Boolean).join('\n\n')
  return (
    <div
      role="alert"
      aria-label={`${agent} wants to merge ${label(block)}`}
      data-testid="merge-request"
      data-status="pending"
      className={`${CARD_BLEED} @container/thread-card my-1.5 flex min-w-0 flex-col rounded-[6px] border border-surface-line bg-surface py-1.5`}
    >
      <div className="flex min-w-0 items-center gap-2 text-sm @max-md/thread-card:grid @max-md/thread-card:grid-cols-[auto_auto_minmax(0,1fr)]" title={tip}>
        <GitMergeIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <a href={block.url} target="_blank" rel="noreferrer" className="shrink-0 tabular-nums underline-offset-2 hover:underline">
          #{block.number}
        </a>
        <span className="min-w-0 truncate text-muted-foreground @max-md/thread-card:wrap-anywhere @max-md/thread-card:whitespace-normal">{block.title}</span>
        {ctx && (
          <span className="ml-auto flex shrink-0 gap-1 pl-3 @max-md/thread-card:col-span-3 @max-md/thread-card:pl-0">
            <Button size="sm" variant="ghost" disabled={pending} onClick={() => answer(false)}>
              Not now
            </Button>
            <Button size="sm" disabled={pending} onClick={() => answer(true)}>
              Merge
            </Button>
          </span>
        )}
      </div>
      {error && (
        <p role="alert" className="pb-1 pl-6 text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}
