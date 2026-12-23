import { useCallback, useContext, useRef, useState } from 'react'
import { CircleSlashIcon, GitMergeIcon, GitPullRequestClosedIcon, LoaderCircleIcon, RefreshCwIcon, TriangleAlertIcon } from '@dorks/ui/icons'
import { livePrOf, mergeCardState, mergeReadiness, type Block, type LivePr, type MergeCardState, type MergeFacts, type MergeReadiness, type SubscriptionView } from '@dorks/shared'
import { errorMessage, useDorksClient, usePullRequest, useSubscriptions } from '@dorks/client/react'
import { Button } from '@dorks/ui/button'
import { Trace, TraceIcon, TraceLine, TraceTitle } from '@dorks/ui/trace'
import { LocalAccessContext } from './LocalRequest'
import { MergeNote, mergeFactsOf, shownStack, useRecheck } from './PullRequestPanel'
import { CARD_FRAME } from './ShipCard'

// The agent asks the owner to merge one of its PRs (docs/autonomy.md, "Asking to merge"). The card follows the pull request, not only
// its own answer: what it shows is mergeCardState over the ask as the transcript has it and the PR's live record, the chat's
// subscription list (one read for the thread, refreshed by the server's feed when a webhook or a merge changes a PR; no card polls).
// So a PR merged from the panel, on GitHub, on another device or by a worker settles every card for it, also far up the transcript
// and after a reload. While it asks, one row: the PR, its title, Not now / Merge. Merge merges the commit the agent asked about, and is
// offered only while the PR, and every PR below it in its stack, can merge now (mergeReadiness, the PR panel's rule); otherwise the
// card says which PR is in the way and why.

type MergeBlock = Extract<Block, { kind: 'merge' }>

const label = (b: MergeBlock) => `${b.repo}#${b.number}`
const sameUrl = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

export function MergeRequestCard({ block }: { block: MergeBlock }) {
  const ctx = useContext(LocalAccessContext)
  return ctx ? <LiveMergeCard block={block} dorkId={ctx.dorkId} /> : <MergeCard block={block} state={mergeCardState(block, block.pr)} />
}

/** The card over the PR's live record, with what only this device knows: its own Merge in flight, a dismissed card opened again. */
function LiveMergeCard({ block, dorkId }: { block: MergeBlock; dorkId: string }) {
  const { actions } = useDorksClient()
  const sub = useSubscriptions(dorkId)?.find((s) => sameUrl(s.url, block.url))
  const [reopened, setReopened] = useState(false)
  const [sending, setSending] = useState<'merge' | 'decline'>()
  // How this device's answer ended, until the transcript and the PR's record say it themselves.
  const [answered, setAnswered] = useState<{ requestId: string; status: 'merged' | 'queued' }>()
  const [error, setError] = useState<string>()
  const busy = useRef(false)
  const answer = async (merge: boolean) => {
    // Not now on a card opened again only folds it back: the agent already heard the first one.
    if (!merge && block.status === 'declined') return setReopened(false)
    if (busy.current) return
    busy.current = true
    setError(undefined)
    setSending(merge ? 'merge' : 'decline')
    try {
      const r = await actions.decideMerge(dorkId, block.requestId, { merge })
      if (r.status === 'merged' || r.status === 'queued') setAnswered({ requestId: block.requestId, status: r.status })
      else if (r.status === 'failed') setError(r.reason ?? 'GitHub did not merge it.')
      else setReopened(false)
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      busy.current = false
      setSending(undefined)
    }
  }
  const waiting = block.status === 'pending' || block.status === 'declined'
  const ask = answered?.requestId === block.requestId && waiting ? { ...block, status: answered.status } : block
  // The thread lays the record over its blocks (withLivePrs); a card drawn outside one reads the same list itself.
  const state = mergeCardState(ask, block.pr ?? (sub && livePrOf(sub)), { merging: sending === 'merge', reopened })
  if (state.kind === 'ask' || state.kind === 'merging') return <LiveAsk block={block} dorkId={dorkId} sub={sub} state={state} busy={!!sending} error={error} onAnswer={answer} />
  return <MergeCard block={block} state={state} error={state.kind === 'failed' ? undefined : error} onReopen={() => setReopened(true)} />
}

/**
 * The ask over the PR's full read (the PR panel's, shared with it): whether the merge can go through now, read again while GitHub
 * computes it. Only a card that still asks reads it. A read that already shows the PR merged or closed settles the card at once.
 */
function LiveAsk({
  block,
  dorkId,
  sub,
  state,
  busy,
  error,
  onAnswer,
}: {
  block: MergeBlock
  dorkId: string
  sub?: SubscriptionView
  state: MergeCardState
  busy: boolean
  error?: string
  onAnswer: (merge: boolean) => void
}) {
  const { actions } = useDorksClient()
  const pr = usePullRequest(dorkId, block.url).data
  const view = pr?.state === 'open' ? pr : undefined
  // The commit the card pins against the head now: new commits were not asked about, so they are not merged from this card.
  const pinned = (f: MergeFacts): MergeFacts => (f.number === block.number ? { ...f, headSha: view?.headSha ?? sub?.headSha, askedSha: block.sha } : f)
  const facts = view
    ? mergeFactsOf(view, shownStack(view)).map(pinned)
    : sub
      ? [pinned({ number: sub.number, state: sub.state, baseRef: sub.baseRef, ...(sub.mergeable === false ? { mergeable: false } : {}) })]
      : undefined
  const readiness = facts ? mergeReadiness(facts) : undefined
  const refresh = useCallback(() => actions.refreshPullRequest(dorkId, block.url), [actions, dorkId, block.url])
  const waited = useRecheck(readiness?.state === 'checking', `${block.url} ${view?.headSha ?? ''}`, refresh)
  if (pr && pr.state !== 'open') {
    const live: LivePr = { state: pr.state, mergedAt: pr.mergedAt, mergedBy: sub?.mergedBy ?? pr.mergedBy?.login }
    return <MergeCard block={block} state={mergeCardState(block, live)} />
  }
  return <MergeRow block={block} merging={state.kind === 'merging'} busy={busy} readiness={readiness} waited={waited} error={error} onAnswer={onAnswer} />
}

const when = (at: number) => new Date(at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })

/** A card that asks nothing now: one quiet line saying what became of the pull request, or the ask itself when there is no live chat around it. */
function MergeCard({ block, state, error, onReopen }: { block: MergeBlock; state: MergeCardState; error?: string; onReopen?: () => void }) {
  if (state.kind === 'ask' || state.kind === 'merging') return <MergeRow block={block} merging={state.kind === 'merging'} />
  const pr = `#${block.number}`
  const line: Record<Exclude<MergeCardState['kind'], 'ask' | 'merging'>, { text: string; icon: typeof GitMergeIcon; tip?: string }> = {
    merged: {
      text: `${pr} merged`,
      icon: GitMergeIcon,
      tip: state.kind === 'merged' ? [`Merged`, state.by && `by ${state.by}`, state.at && `· ${when(state.at)}`].filter(Boolean).join(' ') : undefined,
    },
    closed: { text: `${pr} closed`, icon: GitPullRequestClosedIcon, tip: 'Closed without merging' },
    queued: { text: `Merging ${pr} on GitHub`, icon: LoaderCircleIcon, tip: 'GitHub merges it once its queue, its stack or its checks are through' },
    dismissed: { text: `Not merging ${pr} for now`, icon: CircleSlashIcon },
    superseded: { text: `Asked again about ${pr} below`, icon: RefreshCwIcon },
    failed: { text: `Could not merge ${pr}${state.kind === 'failed' && state.reason ? `: ${state.reason}` : ''}`, icon: TriangleAlertIcon },
  }
  const { text, icon: Icon, tip } = line[state.kind]
  return (
    <Trace data-testid="merge-request" data-status={state.kind} className="my-1.5">
      <TraceLine
        role="status"
        status={state.kind === 'failed' ? 'error' : state.kind === 'queued' ? 'running' : undefined}
        className="text-(length:--text-message)"
        title={[tip, `${label(block)} ${block.title}`].filter(Boolean).join('\n')}
      >
        <TraceIcon>
          <Icon className={state.kind === 'queued' ? 'animate-spin motion-reduce:animate-none' : undefined} />
        </TraceIcon>
        <TraceTitle>{text}</TraceTitle>
        {state.kind === 'dismissed' && onReopen && (
          <button
            type="button"
            data-testid="merge-reopen"
            onClick={onReopen}
            className="shrink-0 rounded-sm text-foreground underline-offset-2 hover:underline focus-visible:underline focus-visible:outline-none"
          >
            Reopen
          </button>
        )}
      </TraceLine>
      {error && <MergeNote error={error} className="items-start pl-6" />}
    </Trace>
  )
}

function MergeRow({
  block,
  merging,
  busy,
  readiness,
  waited,
  error,
  onAnswer,
}: {
  block: MergeBlock
  merging?: boolean
  busy?: boolean
  readiness?: MergeReadiness
  waited?: boolean
  error?: string
  onAnswer?: (merge: boolean) => void
}) {
  const agent = useContext(LocalAccessContext)?.agent ?? 'The agent'
  // GitHub would refuse it, or has not said yet: Merge waits. Checks the repository does not require leave it possible.
  const held = !!readiness && (readiness.blockers.some((b) => b.hard) || (readiness.state === 'checking' && !waited))
  // One row on the surface fill, edged like the thread's other cards: the merge icon, the PR and its title, then Not now / Merge. The agent's note
  // (usually what it just said above) and the commit it asked about are in the row's tooltip.
  const tip = [`${agent} wants to merge ${label(block)} at ${block.sha.slice(0, 7)}`, block.note].filter(Boolean).join('\n\n')
  return (
    <div
      role="alert"
      aria-label={`${agent} wants to merge ${label(block)}`}
      aria-busy={merging || undefined}
      data-testid="merge-request"
      data-status={merging ? 'merging' : 'pending'}
      className={`${CARD_FRAME} my-1.5 flex min-w-0 flex-col rounded-[6px] border border-surface-line bg-surface py-1.5`}
    >
      <div className="flex min-w-0 items-center gap-2 text-sm" title={tip}>
        <GitMergeIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <a href={block.url} target="_blank" rel="noreferrer" className="shrink-0 tabular-nums underline-offset-2 hover:underline">
          #{block.number}
        </a>
        <span className="min-w-0 truncate text-muted-foreground">{block.title}</span>
        {onAnswer && (
          <span className="ml-auto flex shrink-0 gap-1 pl-3">
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => onAnswer(false)}>
              Not now
            </Button>
            <Button
              size="sm"
              variant={!readiness || readiness.state === 'ready' ? 'default' : 'outline'}
              disabled={busy || held}
              title={held ? readiness?.blockers.map((b) => b.label).join(' · ') || undefined : undefined}
              onClick={() => onAnswer(true)}
            >
              {merging && <LoaderCircleIcon aria-hidden className="animate-spin motion-reduce:animate-none" />}
              {merging ? 'Merging' : 'Merge'}
            </Button>
          </span>
        )}
      </div>
      <MergeNote error={error} readiness={merging ? undefined : readiness} waited={waited} className="mt-1 mb-0.5 items-start pl-6" />
    </div>
  )
}
