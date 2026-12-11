import { createContext, Fragment, useContext, useSyncExternalStore } from 'react'
import { Link } from '@tanstack/react-router'
import { CircleCheckIcon, CircleDashedIcon, GitMergeIcon } from 'lucide-react'
import type { Dork, PullRequestView } from '@dorks/client'
import { useOptionalDorksClient } from '@dorks/client/react'
import type { MarkdownWorkerCardProps } from '@dorks/ui/markdown'
import { dorkIconState } from './DorkIcon'
import { WorkerFace } from './DorkFace'
import { PrIcon } from './PrStatus'
import { since } from '../lib/time'
import { isRosterRole, isRosterRuntime, ROSTER_ROLE_LABEL, ROSTER_RUNTIME_INFO, workerModelLabel, type RosterRuntime, type RosterView } from '@dorks/shared/roster'

/** Opens one of the dork's sessions (a worker) beside the chat; without it a worker card links to the session's own page. */
export const OpenSession = createContext<((id: string) => void) | undefined>(undefined)

type Store<T> = { subscribe: (fn: () => void) => () => void; getSnapshot: () => { data?: T } }
const noSubscribe = () => () => {}

/** A query's data from this client's store, live; undefined outside the app (design demos) or before it loads. */
function useQueryData<T>(store: Store<T> | undefined): T | undefined {
  const read = () => store?.getSnapshot().data
  return useSyncExternalStore(store?.subscribe ?? noSubscribe, read, read)
}

/**
 * What the face cannot say on its own: that the worker needs the owner (its question, in amber) or failed. Working, asleep and done
 * are the face's to show.
 */
function attentionOf(w: Dork | null | undefined): string | undefined {
  if (!w) return undefined
  if (w.needsAttention) return w.attention?.text || 'Needs you'
  if (w.state === 'error') return 'Failed'
  return undefined
}

/** The PR the card leads with: the newest open one, else the newest. */
const leadPr = (w: Dork | null | undefined) => {
  const prs = w?.prs?.length ? w.prs : w?.prUrl ? [{ url: w.prUrl, number: Number(/\/pull\/(\d+)/.exec(w.prUrl)?.[1]) || 0, state: w.prState ?? 'open', repo: w.repo }] : []
  return prs.filter((p) => p.state === 'open').at(-1) ?? prs.at(-1)
}

/** The lead PR's CI, as GitHub last said (the PR panel's read, shared and cached): a tick or a spinner, and words only when it fails. */
function Checks({ checks, conflict }: { checks: PullRequestView['checks'] | undefined; conflict?: boolean }) {
  if (conflict) return <span className="text-red-700 dark:text-red-300">conflicts</span>
  if (!checks?.total) return null
  if (checks.failed) return <span className="text-red-700 dark:text-red-300">{checks.failed} failing</span>
  if (checks.pending) return <CircleDashedIcon aria-label="Checks running" className="size-3 motion-safe:animate-spin [animation-duration:3s]" />
  return <CircleCheckIcon aria-label="Checks pass" className="size-3 text-emerald-600 dark:text-emerald-400" />
}

/**
 * A worker as an attachment in a dork's thread (a crew report, or the dork's `worker_share`), the same on the desktop and the phone,
 * in two quiet lines: its face (which shows its live state) beside its title and when it was last active, then where it works (repo,
 * lead PR with that PR's CI) and what it is doing or asks. Tapping it opens the worker's chat. The data is the client's live read of the
 * worker; until it arrives the card shows the title it was shared with, so it is never a broken box.
 */
export function WorkerCard({ id, title, note, crew }: { id: string; title: string; note?: string; crew?: 'note' | 'report' }) {
  const open = useContext(OpenSession)
  const w = useQueryData<Dork | null>(useOptionalDorksClient()?.dork(id))
  const asks = attentionOf(w)
  const shown = w?.title || title
  // A report that opens by restating the task says nothing the title does not.
  const said = note && !note.toLowerCase().startsWith(shown.slice(0, 24).toLowerCase()) ? note : undefined
  const doing = asks ?? ((w?.state === 'working' && w.statusNote) || said)
  const when = w?.lastActivityAt ? since(w.lastActivityAt) : undefined
  const body = (
    <>
      <WorkerFace id={id} state={dorkIconState(w?.state ?? 'idle', { attention: w?.needsAttention })} size={28} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">{shown}</span>
          <WorkerModel w={w} />
          {when && <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{when}</span>}
        </span>
        <MetaLine id={id} w={w} doing={doing} asks={!!asks} />
      </span>
    </>
  )
  const attrs = { 'data-testid': 'worker-card', 'data-crew': crew, 'data-attention': asks ? '' : undefined } as const
  const prefers = prefersOf(w)
  const className = prefers ? CARD : `my-(--card-gap,0.25rem) ${CARD}`
  const card = open ? (
    <button type="button" {...attrs} className={className} onClick={() => open(id)}>
      {body}
    </button>
  ) : (
    <Link to="/dorks" search={{ dork: id }} {...attrs} className={className}>
      {body}
    </Link>
  )
  if (!prefers) return card
  return (
    <div className="my-(--card-gap,0.25rem) w-full max-w-[28rem] min-w-0">
      {card}
      <PrefersLine prefers={prefers} />
    </div>
  )
}

/** The provider the worker's guide preferred for its task but that was not connected when it started (docs/roster.md). */
const prefersOf = (w: Dork | null | undefined) => (w?.rosterPrefers && isRosterRuntime(w.rosterPrefers) ? w.rosterPrefers : undefined)

/**
 * The guide's preferred provider for this worker's task was not connected, so it runs on the best connected model (docs/roster.md):
 * one line under the card with a Connect link, gone once that provider is connected.
 */
function PrefersLine({ prefers }: { prefers: RosterRuntime }) {
  const view = useQueryData<RosterView>(useOptionalDorksClient()?.roster())
  if (view?.connected[prefers]) return null
  return (
    <p data-testid="worker-card-prefers" className="px-3 pt-1 text-xs text-muted-foreground">
      Your guide prefers {ROSTER_RUNTIME_INFO[prefers].family}, but it isn't connected.{' '}
      <Link to="/settings/$page" params={{ page: 'connections' }} className="font-medium whitespace-nowrap text-foreground underline underline-offset-4">
        Connect
      </Link>
    </p>
  )
}

/** The model and effort the worker runs on: the roster's pick when a dork started it (docs/roster.md), its role on hover. */
function WorkerModel({ w }: { w: Dork | null | undefined }) {
  const model = w ? workerModelLabel(w.provider, w.model, w.effort) : undefined
  if (!model) return null
  const role = w?.rosterRole && isRosterRole(w.rosterRole) ? ROSTER_ROLE_LABEL[w.rosterRole].toLowerCase() : undefined
  return (
    <span data-testid="worker-card-model" className="shrink-0 text-xs text-muted-foreground" title={role ? `Picked for ${role} from your model roster` : undefined}>
      {model}
    </span>
  )
}

// Flat: a hairline edge, no shadow. Hover tints it on a pointer that hovers; a press squeezes it a little.
const CARD =
  'flex w-full max-w-[28rem] min-w-0 items-center gap-2.5 rounded-[10px] border border-border/70 px-3 py-2 text-left no-underline outline-none ' +
  'transition-[background-color,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.99] [@media(hover:hover)]:hover:bg-muted/40 focus-visible:ring-3 focus-visible:ring-ring/30'

/** One line: its repository, its lead PR with that PR's CI as an icon, and what it is doing or asks (amber when it needs the owner). */
function MetaLine({ id, w, doing, asks }: { id: string; w: Dork | null | undefined; doing?: string; asks: boolean }) {
  const client = useOptionalDorksClient()
  const pr = leadPr(w)
  const live = pr?.state === 'open' && pr.url ? pr.url : undefined
  const view = useQueryData<PullRequestView | null>(live ? client?.pullRequest(id, live) : undefined)
  const repo = w?.repo?.split('/').pop()
  const parts = [
    repo && <span className="shrink-0">{repo}</span>,
    pr && (
      <span className="flex shrink-0 items-center gap-1">
        {pr.state === 'merged' ? <GitMergeIcon aria-hidden className="size-3 text-violet-600 dark:text-violet-400" /> : <PrIcon state={pr.state} className="size-3" />}#{pr.number}
        {live && <Checks checks={view?.checks} conflict={'conflict' in pr && !!pr.conflict} />}
      </span>
    ),
    doing && <span className={`min-w-0 truncate ${asks ? 'text-amber-700 dark:text-amber-300' : ''}`}>{doing}</span>,
  ].filter(Boolean)
  if (!parts.length) return null
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
      {parts.map((p, i) => (
        <Fragment key={i}>
          {i > 0 && <span aria-hidden>·</span>}
          {p}
        </Fragment>
      ))}
    </span>
  )
}

/** A worker attachment in a dork's message (Markdown's `workerCard`). */
export function MarkdownWorkerCard({ id, text }: MarkdownWorkerCardProps) {
  return <WorkerCard id={id} title={text} />
}
