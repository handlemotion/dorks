import { createContext, useContext, useSyncExternalStore, type ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { CircleAlertIcon, CircleCheckIcon, CircleDashedIcon, CircleXIcon, GitMergeIcon } from 'lucide-react'
import type { Dork, PullRequestView } from '@dorks/client'
import { useOptionalDorksClient } from '@dorks/client/react'
import type { MarkdownWorkerCardProps } from '@dorks/ui/markdown'
import { dorkIconState } from './DorkIcon'
import { WorkerFace } from './DorkFace'
import { PrIcon } from './PrStatus'
import { since } from '../lib/time'

/** Opens one of the dork's sessions (a worker) beside the chat; without it a worker card links to the session's own page. */
export const OpenSession = createContext<((id: string) => void) | undefined>(undefined)

type Store<T> = { subscribe: (fn: () => void) => () => void; getSnapshot: () => { data?: T } }
const noSubscribe = () => () => {}

/** A query's data from this client's store, live; undefined outside the app (design demos) or before it loads. */
function useQueryData<T>(store: Store<T> | undefined): T | undefined {
  const read = () => store?.getSnapshot().data
  return useSyncExternalStore(store?.subscribe ?? noSubscribe, read, read)
}

/** The worker's status as its card says it: what the face cannot (needs you, failed), and working or done. */
type Status = { label: string; tone: 'working' | 'attention' | 'done' | 'failed' }
function statusOf(w: Dork | null | undefined): Status | undefined {
  if (!w) return undefined
  if (w.needsAttention) return { label: 'Needs you', tone: 'attention' }
  if (w.state === 'error') return { label: 'Failed', tone: 'failed' }
  if (w.state === 'working' || w.state === 'creating' || w.state === 'waking') return { label: 'Working', tone: 'working' }
  return { label: 'Done', tone: 'done' }
}

// A tinted pill (the hue's light fill and its dark text, a ring in its own colour), as a status badge reads everywhere in the app.
const TONE: Record<Status['tone'], string> = {
  working: 'bg-muted text-muted-foreground',
  attention: 'bg-amber-500/12 text-amber-700 ring-1 ring-amber-600/15 dark:text-amber-300 dark:ring-amber-300/20',
  done: 'bg-emerald-500/12 text-emerald-700 ring-1 ring-emerald-600/15 dark:text-emerald-300 dark:ring-emerald-300/20',
  failed: 'bg-red-500/12 text-red-700 ring-1 ring-red-600/15 dark:text-red-300 dark:ring-red-300/20',
}

/** The PR the card leads with: the newest open one, else the newest. */
const leadPr = (w: Dork | null | undefined) => {
  const prs = w?.prs?.length ? w.prs : w?.prUrl ? [{ url: w.prUrl, number: Number(/\/pull\/(\d+)/.exec(w.prUrl)?.[1]) || 0, state: w.prState ?? 'open', repo: w.repo }] : []
  return prs.filter((p) => p.state === 'open').at(-1) ?? prs.at(-1)
}

/** The lead PR's CI, as GitHub last said (the PR panel's read, shared and cached): failing, running or passing. */
function Checks({ checks, conflict }: { checks: PullRequestView['checks'] | undefined; conflict?: boolean }) {
  if (conflict)
    return (
      <Meta icon={<CircleAlertIcon className="size-3.5 text-red-600 dark:text-red-400" />} className="text-red-700 dark:text-red-300">
        Conflicts
      </Meta>
    )
  if (!checks?.total) return null
  if (checks.failed)
    return (
      <Meta icon={<CircleXIcon className="size-3.5 text-red-600 dark:text-red-400" />} className="text-red-700 dark:text-red-300">
        {checks.failed} failing
      </Meta>
    )
  if (checks.pending) return <Meta icon={<CircleDashedIcon className="size-3.5 motion-safe:animate-spin [animation-duration:3s]" />}>Checks running</Meta>
  return <Meta icon={<CircleCheckIcon className="size-3.5 text-emerald-600 dark:text-emerald-400" />}>Checks pass</Meta>
}

function Meta({ icon, children, className = '' }: { icon?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <span className={`flex min-w-0 shrink-0 items-center gap-1 ${className}`}>
      {icon && (
        <span aria-hidden className="flex shrink-0">
          {icon}
        </span>
      )}
      <span className="truncate">{children}</span>
    </span>
  )
}

/**
 * A worker as an attachment in a dork's thread (a crew report, or the dork's `worker_share`), the same on the desktop and the phone:
 * the worker's face with its live state, its title and status, its repository and lead PR with that PR's CI, and its last activity
 * (what it says it is doing, or the start of its report, and when). Tapping it opens the worker's chat. The data is the client's live
 * read of the worker; until it arrives the card shows the title it was shared with, so it is never a broken box.
 */
export function WorkerCard({ id, title, note, crew }: { id: string; title: string; note?: string; crew?: 'note' | 'report' }) {
  const open = useContext(OpenSession)
  const w = useQueryData<Dork | null>(useOptionalDorksClient()?.dork(id))
  const status = statusOf(w)
  const { doing, when } = activity(w, note)
  const body = (
    <>
      <WorkerFace id={id} state={dorkIconState(w?.state ?? 'idle', { attention: w?.needsAttention })} size={36} className="self-start" />
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex min-w-0 items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">{w?.title || title}</span>
          {status && <span className={`inline-flex h-5 shrink-0 items-center rounded-full px-2 text-xs ${TONE[status.tone]}`}>{status.label}</span>}
        </span>
        <WhereLine id={id} w={w} when={doing ? undefined : when} />
        {doing && (
          <span className="flex min-w-0 items-baseline gap-2 text-xs text-muted-foreground/80">
            <span className="min-w-0 flex-1 truncate">{doing}</span>
            {when && <span className="shrink-0 tabular-nums">{when}</span>}
          </span>
        )}
      </span>
    </>
  )
  const attrs = { 'data-testid': 'worker-card', 'data-crew': crew, 'data-status': status?.tone } as const
  return open ? (
    <button type="button" {...attrs} className={CARD} onClick={() => open(id)}>
      {body}
    </button>
  ) : (
    <Link to="/dorks" search={{ dork: id }} {...attrs} className={CARD}>
      {body}
    </Link>
  )
}

// A raised card: white on a ring and a crisp 1px drop in light; one step up with a 0.5px outline and a black drop in dark. It squeezes a
// little when pressed; hover only tints it, on a pointer that hovers.
const CARD =
  'my-1 flex w-full max-w-[28rem] min-w-0 items-center gap-3 rounded-[12px] bg-background px-3 py-2.5 text-left no-underline outline-none ' +
  'shadow-[0_0_0_1px_rgb(0_0_0/0.07),0_1px_2px_0_rgb(0_0_0/0.12)] dark:bg-white/[0.04] dark:shadow-[0_0_0_0.5px_rgb(255_255_255/0.14),0_1px_2px_0_rgb(0_0_0/0.5)] ' +
  'transition-[background-color,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.99] [@media(hover:hover)]:hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/30'

/**
 * Its last activity: what it says it is doing (or what it needs, or the start of its report) and how long ago. With nothing to say, the
 * time ends the line above.
 */
const activity = (w: Dork | null | undefined, note?: string) => ({
  doing: (w?.state === 'working' && w.statusNote) || w?.attention?.text || note,
  when: w?.lastActivityAt ? since(w.lastActivityAt) : undefined,
})

/** Where it works: its repository, its lead PR (state and number) and that PR's CI; and its last activity's time when given. */
function WhereLine({ id, w, when }: { id: string; w: Dork | null | undefined; when?: string }) {
  const client = useOptionalDorksClient()
  const pr = leadPr(w)
  const live = pr?.state === 'open' && pr.url ? pr.url : undefined
  const view = useQueryData<PullRequestView | null>(live ? client?.pullRequest(id, live) : undefined)
  const repo = w?.repo?.split('/').pop()
  if (!repo && !pr && !when) return null
  return (
    <span className="flex min-w-0 items-center gap-2.5 text-xs text-muted-foreground">
      {repo && <span className="min-w-0 truncate">{repo}</span>}
      {pr && <Meta icon={pr.state === 'merged' ? <GitMergeIcon className="size-3.5 text-violet-600 dark:text-violet-400" /> : <PrIcon state={pr.state} className="size-3.5" />}>#{pr.number}</Meta>}
      {live && <Checks checks={view?.checks} conflict={'conflict' in pr! && !!pr.conflict} />}
      {when && <span className="ml-auto shrink-0 text-muted-foreground/80 tabular-nums">{when}</span>}
    </span>
  )
}

/** A worker attachment in a dork's message (Markdown's `workerCard`). */
export function MarkdownWorkerCard({ id, text }: MarkdownWorkerCardProps) {
  return <WorkerCard id={id} title={text} />
}
