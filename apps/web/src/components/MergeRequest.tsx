import { useCallback, useContext } from 'react'
import { CircleSlashIcon, GitMergeIcon, RefreshCwIcon, TriangleAlertIcon } from 'lucide-react'
import { mergeReadiness, type Block, type MergeReadiness } from '@dorks/shared'
import { useDorksClient, usePullRequest } from '@dorks/client/react'
import { Button } from '@dorks/ui/button'
import { Trace, TraceIcon, TraceLine, TraceTitle } from '@dorks/ui/trace'
import { usePending } from '../lib/pending'
import { LocalAccessContext } from './LocalRequest'
import { MergeNote, mergeFactsOf, shownStack, useRecheck } from './PullRequestPanel'
import { CARD_FRAME } from './ShipCard'

// The agent asks the owner to merge one of its PRs (docs/autonomy.md, "Asking to merge"). While it waits, one row: the PR, its title,
// Not now / Merge. Merge merges the commit the agent asked about, so a later push is never merged unseen. Once answered,
// one line in the thread. Merge follows the PR panel's rule (mergeReadiness): it is offered only while the PR, and every PR below it in
// its stack, can merge now; otherwise the card says which PR is in the way and why.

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
  return ctx ? <LiveMergePrompt block={block} dorkId={ctx.dorkId} /> : <MergeRow block={block} />
}

/** The card over the PR's live read: whether the merge can go through now, read again while GitHub computes it. */
function LiveMergePrompt({ block, dorkId }: { block: MergeBlock; dorkId: string }) {
  const { actions } = useDorksClient()
  const pr = usePullRequest(dorkId, block.url).data
  const view = pr?.state === 'open' ? pr : undefined
  const readiness = view ? mergeReadiness(mergeFactsOf(view, shownStack(view))) : undefined
  const refresh = useCallback(() => actions.refreshPullRequest(dorkId, block.url), [actions, dorkId, block.url])
  const waited = useRecheck(readiness?.state === 'checking', `${block.url} ${view?.headSha ?? ''}`, refresh)
  return <MergeRow block={block} readiness={readiness} waited={waited} />
}

function MergeRow({ block, readiness, waited }: { block: MergeBlock; readiness?: MergeReadiness; waited?: boolean }) {
  const ctx = useContext(LocalAccessContext)
  const agent = ctx?.agent ?? 'The agent'
  // GitHub would refuse it, or has not said yet: Merge waits. Checks the repository does not require leave it possible.
  const held = !!readiness && (readiness.blockers.some((b) => b.hard) || (readiness.state === 'checking' && !waited))
  const { actions } = useDorksClient()
  const { run, pending } = usePending()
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
      className={`${CARD_FRAME} my-1.5 flex min-w-0 flex-col rounded-[6px] border border-surface-line bg-surface py-1.5`}
    >
      <div className="flex min-w-0 items-center gap-2 text-sm" title={tip}>
        <GitMergeIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <a href={block.url} target="_blank" rel="noreferrer" className="shrink-0 tabular-nums underline-offset-2 hover:underline">
          #{block.number}
        </a>
        <span className="min-w-0 truncate text-muted-foreground">{block.title}</span>
        {ctx && (
          <span className="ml-auto flex shrink-0 gap-1 pl-3">
            <Button size="sm" variant="ghost" disabled={pending} onClick={() => answer(false)}>
              Not now
            </Button>
            <Button size="sm" variant={!readiness || readiness.state === 'ready' ? 'default' : 'outline'} disabled={pending || held} onClick={() => answer(true)}>
              Merge
            </Button>
          </span>
        )}
      </div>
      <MergeNote readiness={readiness} waited={waited} className="mt-1 mb-0.5 items-start pl-6" />
    </div>
  )
}
