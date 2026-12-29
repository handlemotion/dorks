import { useErrorToast } from '../lib/errorToast'
import { fixRequest, mergeBlocker, mergeReadiness, type MergeBlocker, type MergeFacts, type MergeFix, type MergeReadiness, type VerificationRun } from '@dorks/shared'
import { runState } from './VerificationCard'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  ArrowLeftIcon,
  CheckIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleMinusIcon,
  CircleXIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ChevronsDownUpIcon,
  ChevronsUpDownIcon,
  CopyIcon,
  ExternalLinkIcon,
  GitCompareArrowsIcon,
  GitMergeIcon,
  GitPullRequestArrowIcon,
  LoaderIcon,
  RefreshCwIcon,
  WrapTextIcon,
  WrenchIcon,
} from '@dorks/ui/icons'
import { PatchDiff } from './diffs'
import { useTheme } from 'next-themes'
import type { MergeMethod, PullRequestComment, PullRequestSection, PullRequestView } from '@dorks/client'
import { Button } from '@dorks/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@dorks/ui/dropdown-menu'
import { DorkPulse, PanelLoader } from '@dorks/ui/dork-loader'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@dorks/ui/tabs'
import { AgentMarkdown } from './ChatBlock'
import { EmptyState } from './EmptyState'
import { BAR_BUTTON } from './PreviewBrowser'
import { Tip } from './Tip'
import { PrIcon, prStatus, type PrStatusState } from './PrStatus'

// The Changes tab of Chat details, pull request first: its state, repository, title and one line of who, where and how big on
// top, then in-panel tabs for its overview (the description in collapsible sections), its files (the diff) and its comments. Before a pull
// request exists it is the plain list of files the agent changed.

export type FileChange = { path: string; additions: number; deletions: number; /** The file's unified diff (`git diff` output), when loaded: the row opens it. */ patch?: string }

/** The session's pull request as Chat details gets it: the live read and what the panel can do with it. */
export type PullRequestPanelData = {
  /** undefined while loading; null when the session has none. */
  view: PullRequestView | null | undefined
  /** Why GitHub could not be read (the last good read stays shown). */
  error?: string
  merge?: (method: MergeMethod, sha: string) => Promise<void>
  /** Marks a draft ready for review. */
  markReady?: () => Promise<void>
  refresh?: () => void
}

/** The tab look of Chat details and of the PR inside it: one 28px box selected or not, a grey fill when selected. Instant. */
export const TAB_CLASS =
  "h-7 flex-none gap-1.5 rounded-(--control-radius) px-2 py-0 transition-none text-[13px] font-normal text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground data-active:bg-foreground/[0.07] data-active:text-foreground dark:data-active:bg-foreground/[0.08] [&_svg:not([class*='size-'])]:size-3.5"

/** The PR's action buttons, as tall as the tabs beside them. */
const ACTION_BUTTON = 'h-7 px-2.5'

export const sum = (changes: FileChange[], key: 'additions' | 'deletions') => changes.reduce((n, c) => n + c[key], 0)

export function Stat({ additions, deletions }: { additions: number; deletions: number }) {
  return (
    <span className="tabular-nums">
      <span className="text-emerald-600 dark:text-emerald-400">+{additions}</span> <span className="text-red-600 dark:text-red-400">−{deletions}</span>
    </span>
  )
}

type Section = 'overview' | 'files' | 'checks' | 'comments'

/** One PR of a GitHub stack, as the overview lists it: the bottom first, `current` the one shown. */
export type PrStackEntry = {
  url: string
  number?: number
  title?: string
  state?: PrStatusState
  draft?: boolean
  current: boolean
  /** The PR below it in the stack, whose branch it builds on. */
  parent?: string
  /** A merge of the stack that takes it along is under way on GitHub. */
  merging?: boolean
  /** A PR of the stack the session does not follow: Dorks cannot read it, so its row opens it on GitHub. */
  unfollowed?: boolean
}

/**
 * The stack the shown PR is in: GitHub's own list from the live read (every PR of it, the session's or not), else the session's PRs of
 * it. A merge the session already recorded wins over a read that still says open (merges are final).
 */
export function shownStack(view: PullRequestView, known?: PrStackEntry[]): PrStackEntry[] | undefined {
  if (!view.stack) return known
  const merged = new Set(known?.filter((p) => p.state === 'merged').map((p) => p.url.toLowerCase()))
  const followed = new Set(known?.map((p) => p.url.toLowerCase()))
  return view.stack.prs.map((p, i, all) => {
    const current = p.number === view.number
    const state = current ? view.state : merged.has(p.url.toLowerCase()) ? 'merged' : p.state
    const unfollowed = !current && !followed.has(p.url.toLowerCase())
    return { url: p.url, number: p.number, title: p.title, state, draft: p.draft, current, parent: i ? all[i - 1].url : undefined, ...(unfollowed ? { unfollowed } : {}) }
  })
}

export function PullRequestPanel({
  changes,
  pr,
  pullRequest,
  stack,
  verifications,
  onOpenPr,
  onAsk,
  emptyLabel,
}: {
  /** What the agent changed locally, shown before a pull request exists. */
  changes: FileChange[]
  /** The bar's words when no PR is shown (default: "No pull request yet"). */
  emptyLabel?: string
  /** The PR link alone, when the live read is not available (the design demo, older data). */
  pr?: { url: string; number?: number; state?: PrStatusState }
  pullRequest?: PullRequestPanelData
  /** The GitHub stack this PR is in, as the session's PRs know it (the live read's own list wins), when it is in one. */
  stack?: PrStackEntry[]
  verifications?: VerificationRun[]
  /** Opens another of the session's PRs (a stack entry) in its tab. */
  onOpenPr?: (url: string) => void
  onAsk?: (text: string) => void
}) {
  // Only the PR this panel is for: a read cached for another PR (the session's headline moved on) is not shown as this one.
  const live = pullRequest?.view
  const view = live && (!pr?.url || live.url.toLowerCase() === pr.url.toLowerCase()) ? live : undefined
  // A minute clock for "Merged 5m ago"; a refresh every minute while the panel is open (the poller's updates refresh it sooner).
  const now = useNow()
  const refresh = pullRequest?.refresh
  // A read that failed (GitHub's rate limit, an outage) is tried again on the same clock, so the error goes once GitHub answers.
  const failed = !view && !!pullRequest?.error
  // Opening the tab over a read from earlier reads GitHub again: what the merge button says has to be true now, not when it was last open.
  const cached = useRef(!!view)
  useEffect(() => {
    if (cached.current) refresh?.()
    cached.current = false
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useEffect(() => {
    if (!refresh || !(failed || view?.state === 'open')) return
    // Not from a hidden window: each refresh is several GitHub reads, and the live stream refreshes it when the PR changes anyway.
    const t = window.setInterval(() => {
      if (document.visibilityState === 'visible') refresh()
    }, 60_000)
    return () => window.clearInterval(t)
  }, [refresh, view, failed])

  if (!view) return <PrFallback changes={changes} pr={pr} pullRequest={pullRequest} emptyLabel={emptyLabel} />
  return <PullRequestView view={view} data={pullRequest} now={now} stack={stack} verifications={verifications} onOpenPr={onOpenPr} onAsk={onAsk} />
}

function PrFallback({ changes, pr, pullRequest, emptyLabel }: Pick<Parameters<typeof PullRequestPanel>[0], 'changes' | 'pr' | 'pullRequest' | 'emptyLabel'>) {
  const loading = pullRequest && pullRequest.view === undefined && !pullRequest.error
  // A PR on its way from GitHub: the page's shape, not the plain file list (whose empty state says there are no changes).
  if (loading && pr) return <PanelLoader label="Loading pull request" />
  return (
    <div className="flex min-h-full flex-col text-sm">
      <FilesBar pr={pr} loading={loading} error={pullRequest?.error} onRetry={pullRequest?.refresh} changes={changes} emptyLabel={emptyLabel} />
      {/* A PR GitHub could not be read for: the error above says so, not "No changes yet". */}
      {pr && pullRequest && !loading && !pullRequest.error && changes.length === 0 ? (
        <EmptyState face="sad" title="Pull request details unavailable" description="Open the pull request on GitHub to see its details." />
      ) : (
        (!pr || !pullRequest?.error || changes.length > 0) && <FileList changes={changes} />
      )}
    </div>
  )
}

/** The pull request page while its first read is on its way: the header, the tabs and a description, as grey bars where they will be. */

/** The bar above the plain file list: the PR link (or that there is none yet) and the diff stats. */
function FilesBar({
  pr,
  loading,
  error,
  onRetry,
  changes,
  emptyLabel = 'No pull request yet',
}: {
  pr?: { url: string; number?: number; state?: PrStatusState }
  loading?: boolean
  error?: string
  onRetry?: () => void
  changes: FileChange[]
  emptyLabel?: string
}) {
  useErrorToast(error)
  return (
    <div className="flex h-10 shrink-0 items-center gap-2 border-b px-(--details-text)">
      <PrIcon state={pr?.state} className="size-3.5 shrink-0" />
      {pr ? (
        <a href={pr.url} target="_blank" rel="noreferrer" className="flex min-w-0 items-center gap-1.5 hover:underline">
          <span className="truncate">{pr.number ? `Pull request #${pr.number}` : 'Pull request'}</span>
          <ExternalLinkIcon className="size-3 shrink-0 text-muted-foreground" />
        </a>
      ) : loading ? (
        <DorkPulse label="Loading pull request" />
      ) : (
        <span className="text-muted-foreground">{emptyLabel}</span>
      )}
      {error && onRetry && (
        <Tip label="Try again">
          <Button variant="ghost" size="icon-sm" className={`-my-2 shrink-0 ${BAR_BUTTON}`} aria-label="Try again" onClick={onRetry}>
            <RefreshCwIcon />
          </Button>
        </Tip>
      )}
      {changes.length > 0 && (
        <span className="ml-auto text-xs">
          <Stat additions={sum(changes, 'additions')} deletions={sum(changes, 'deletions')} />
        </span>
      )}
    </div>
  )
}

function PullRequestView({
  view,
  data,
  now,
  stack,
  verifications,
  onOpenPr,
  onAsk,
}: {
  view: PullRequestView
  data?: PullRequestPanelData
  now: number
  stack?: PrStackEntry[]
  verifications?: VerificationRun[]
  onOpenPr?: (url: string) => void
  onAsk?: (text: string) => void
}) {
  // A section GitHub did not return this time: say so, rather than show it as empty.
  const gone = (section: PullRequestSection) => (view.unavailable?.includes(section) ? <Unavailable section={section} onRetry={data?.refresh} /> : undefined)
  const [section, setSection] = useState<Section>('overview')
  const files: FileChange[] = view.files.map((f) => ({ path: f.path, additions: f.additions, deletions: f.deletions, patch: f.patch }))
  // Every diff starts open, files a later push adds too: what the owner folds is what is kept.
  const [closed, setClosed] = useState<Set<string>>(() => new Set())
  const [wrap, setWrap] = useState(false)
  const withPatch = files.filter((c) => c.patch)
  const open = new Set(withPatch.filter((c) => !closed.has(c.path)).map((c) => c.path))
  const anyOpen = open.size > 0
  // A stack merge GitHub is still carrying out: the PRs it takes along show as merging until each one reads merged.
  const [merging, setMerging] = useState<ReadonlySet<string>>(() => new Set())
  const listed = shownStack(view, stack)
  const shown = listed?.map((p) => (merging.has(p.url) && p.state === 'open' ? { ...p, merging: true } : p))
  const settled = listed
    ?.filter((p) => merging.has(p.url) && p.state !== 'open')
    .map((p) => p.url)
    .join(' ')
  useEffect(() => {
    if (settled) setMerging((m) => new Set([...m].filter((u) => !settled.split(' ').includes(u))))
  }, [settled])
  useEffect(() => {
    if (!merging.size) return
    // GitHub's webhooks or the next read record each merge; past a few minutes, what it shows is what there is.
    const t = window.setTimeout(() => setMerging(new Set()), STACK_MERGE_WAIT_MS)
    return () => window.clearTimeout(t)
  }, [merging])
  const step = usePrStep({ view, data, stack: shown, onAsk, onStackMerge: (urls) => setMerging(new Set(urls)) })
  return (
    <div className="flex min-h-full flex-col text-sm">
      <div className="px-(--details-text) pt-5 pb-6">
        <div className="flex items-center gap-2">
          <PrState view={view} now={now} />
          <a href={view.url} target="_blank" rel="noreferrer" className="min-w-0 truncate text-muted-foreground tabular-nums hover:text-foreground hover:underline" title="Open on GitHub">
            {view.repo} #{view.number}
          </a>
        </div>
        <h2 className="mt-2 text-lg leading-snug text-pretty">{view.title}</h2>
        <PrMeta view={view} />
        {view.limitedUntil && (
          <p className="mt-2 text-xs text-muted-foreground">
            GitHub's hourly API limit for the Dorks app is used up. Showing the last read until {new Date(view.limitedUntil).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.
          </p>
        )}
        {shown && <StackList stack={shown} issues={stackIssues(view)} onOpenPr={onOpenPr} />}
      </div>
      <Tabs value={section} onValueChange={(v) => setSection(v as Section)} className="min-h-0 flex-1 gap-0">
        <div className="shrink-0 border-b px-(--details-edge) pb-3">
          {/* The tabs keep their row: actions that do not fit beside them (two fixes and the merge) wrap under, on the right. */}
          <div className="flex flex-wrap items-center gap-x-0.5 gap-y-2">
            <TabsList className="h-7! min-w-0 justify-start gap-0.5 overflow-x-auto rounded-none bg-transparent p-0 [scrollbar-width:none]">
              <TabsTrigger value="overview" className={TAB_CLASS}>
                Overview
              </TabsTrigger>
              <TabsTrigger value="files" className={TAB_CLASS}>
                Files <span className="text-muted-foreground tabular-nums">{view.changedFiles || files.length}</span>
              </TabsTrigger>
              {(view.checks.total > 0 || view.unavailable?.includes('checks')) && (
                <TabsTrigger value="checks" className={TAB_CLASS}>
                  Checks <ChecksCount checks={view.checks} />
                </TabsTrigger>
              )}
              <TabsTrigger value="comments" className={TAB_CLASS}>
                Comments {view.comments.length > 0 && <span className="text-muted-foreground tabular-nums">{view.comments.length}</span>}
              </TabsTrigger>
            </TabsList>
            {step.actions}
          </div>
          {step.note}
        </div>
        <TabsContent value="overview">
          <PrVerificationStatus view={view} runs={verifications} />
          <Overview view={view} />
        </TabsContent>
        <TabsContent value="files" className="flex flex-col">
          {withPatch.length > 0 && (
            <div className="flex h-9 items-center gap-0.5 border-b pr-(--details-edge) pl-(--details-text)">
              <span className="text-xs">
                <Stat additions={view.additions} deletions={view.deletions} />
              </span>
              <span className="ml-auto flex items-center gap-0.5">
                <Tip label="Wrap lines">
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className={`${BAR_BUTTON} size-7! transition-none ${wrap ? 'bg-foreground/[0.07] text-foreground hover:bg-foreground/[0.07]' : ''}`}
                    aria-label="Wrap lines"
                    aria-pressed={wrap}
                    onClick={() => setWrap(!wrap)}
                  >
                    <WrapTextIcon />
                  </Button>
                </Tip>
                <Tip label={anyOpen ? 'Collapse all' : 'Expand all'}>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className={`${BAR_BUTTON} size-7!`}
                    aria-label={anyOpen ? 'Collapse all' : 'Expand all'}
                    onClick={() => setClosed(anyOpen ? new Set(withPatch.map((c) => c.path)) : new Set())}
                  >
                    {anyOpen ? <ChevronsDownUpIcon /> : <ChevronsUpDownIcon />}
                  </Button>
                </Tip>
              </span>
            </div>
          )}
          <FileList
            unavailable={gone('files')}
            changes={files}
            open={open}
            wrap={wrap}
            onToggle={(path) =>
              setClosed((current) => {
                const next = new Set(current)
                if (!next.delete(path)) next.add(path)
                return next
              })
            }
          />
        </TabsContent>
        <TabsContent value="checks" className="flex flex-col">
          {gone('checks') ?? <Checks view={view} />}
        </TabsContent>
        <TabsContent value="comments" className="flex flex-col">
          {gone('comments') ?? <Comments view={view} now={now} onAsk={onAsk} />}
        </TabsContent>
      </Tabs>
    </div>
  )
}

/** "Open", "Draft", "Merged 5m ago", "Closed": the PR's state in its colour, as on GitHub. */
function PrState({ view, now }: { view: PullRequestView; now: number }) {
  const { Icon, label, className } = prStatus(view.state, view.draft)
  return (
    <span className={`flex items-center shrink-0 gap-1.5 ${className}`}>
      <Icon className="size-3.5" />
      {label}
      {view.state === 'merged' && view.mergedAt ? ` ${ago(view.mergedAt, now)}` : ''}
    </span>
  )
}

const METHOD_KEY = 'dorks.merge-method'
const METHOD_LABEL: Record<MergeMethod, string> = { squash: 'Squash and merge', merge: 'Create a merge commit', rebase: 'Rebase and merge' }
const METHOD_BUTTON: Record<MergeMethod, string> = { squash: 'Squash and merge', merge: 'Merge pull request', rebase: 'Rebase and merge' }

/** The merge method last used, remembered per browser, when this repository allows it. */
function useMergeMethod(allowed: MergeMethod[]) {
  const [saved, setSaved] = useState<MergeMethod | undefined>(() => {
    try {
      return (localStorage.getItem(METHOD_KEY) as MergeMethod | null) ?? undefined
    } catch {
      return undefined
    }
  })
  const method = saved && allowed.includes(saved) ? saved : (allowed[0] ?? 'squash')
  const set = (m: MergeMethod) => {
    setSaved(m)
    try {
      localStorage.setItem(METHOD_KEY, m)
    } catch {
      /* private mode: keep it in memory */
    }
  }
  return [method, set] as const
}

/** GitHub's merge green, at the small control size. */
const MERGE_BUTTON = 'bg-emerald-600 text-white hover:bg-emerald-700 dark:bg-emerald-600 dark:hover:bg-emerald-500'
/** A blocker the agent can fix (conflicts, failing checks): red fill, white text. */
const BLOCKER_BUTTON = 'bg-red-600 text-white hover:bg-red-700 dark:bg-red-600 dark:hover:bg-red-500'

/** Every PR of the shown one's stack (it alone when it is in none) with what decides whether it can merge, the bottom first. */
function stackFacts(view: PullRequestView): MergeFacts[] {
  const own: MergeFacts = { number: view.number, state: view.state, draft: view.draft, baseRef: view.baseRef, mergeable: view.mergeable, mergeableState: view.mergeableState, checks: view.checks }
  const listed = view.stack?.prs
  if (!listed?.some((p) => p.number === view.number)) return [own]
  return listed.map((p) =>
    p.number === view.number ? own : { number: p.number, state: p.state, draft: p.draft, baseRef: p.baseRef, mergeable: p.mergeable, mergeableState: p.mergeableState, checks: p.checks },
  )
}

/**
 * The PRs a merge of the shown one takes, with what decides whether each can merge: it and every PR below it in its stack. GitHub
 * merges them bottom up, so one that cannot merge stops them all. `stack`: the shown list, whose recorded merges win over a read
 * that still says open.
 */
export function mergeFactsOf(view: PullRequestView, stack?: PrStackEntry[]): MergeFacts[] {
  const all = stackFacts(view)
  const recorded = (n: number) => stack?.find((p) => p.number === n)?.state as MergeFacts['state'] | undefined
  return all.slice(0, all.findIndex((p) => p.number === view.number) + 1).map((p) => (p.number === view.number ? p : { ...p, state: recorded(p.number) ?? p.state }))
}

const ISSUE: Partial<Record<MergeBlocker['reason'], string>> = { conflict: 'Conflict', checks_failing: 'Checks failing', behind: 'Behind', blocked: 'Blocked' }

/** What keeps each open PR of the stack from merging, by number, in a word for its row in the stack list. */
function stackIssues(view: PullRequestView): Map<number, string> {
  const out = new Map<number, string>()
  for (const p of stackFacts(view)) {
    const b = mergeBlocker(p, true)
    const word = b && b !== 'checking' ? ISSUE[b.reason] : undefined
    if (word) out.set(p.number, word)
  }
  return out
}

/** GitHub computes mergeability a moment after a push: while a PR has none yet, it is read again this long apart, then left alone. */
const RECHECK_MS = [1_500, 2_500, 4_000, 6_000, 8_000, 10_000]

/**
 * Reads the view again a few times while GitHub is still computing whether a PR can merge (`checking`), starting over for a new
 * `key` (another head). True once the reads are used up and GitHub still has not said.
 */
export function useRecheck(checking: boolean, key: string, refresh?: () => void): boolean {
  const [tries, setTries] = useState({ key, n: 0 })
  const n = tries.key === key ? tries.n : 0
  const read = useRef(refresh)
  read.current = refresh
  const can = !!refresh
  useEffect(() => {
    if (!checking || !can || n >= RECHECK_MS.length) return
    const t = window.setTimeout(() => {
      read.current?.()
      setTries({ key, n: n + 1 })
    }, RECHECK_MS[n])
    return () => window.clearTimeout(t)
  }, [checking, can, key, n])
  return checking && (!can || n >= RECHECK_MS.length)
}

/**
 * The PR's next step, on the right of its tabs, and the line under them that says why it is not a plain merge. The merge button is
 * green only when every PR the merge takes can merge now (mergeReadiness: the shown PR and each one below it in its stack).
 * Otherwise it is grey, the line names the PR in the way and why ("#198 has a conflict with main"), and the button beside it asks
 * the worker to fix that ("Resolve conflicts", "Fix checks"). While GitHub is still computing a PR's mergeability the button waits
 * and the view is read again. A merge GitHub refuses anyway (something changed since the last read) says so in the line, and the
 * view is read again so the button shows what stopped it. A draft's one step is "Ready for review"; a merged or closed PR has none.
 */
function usePrStep({
  view,
  data,
  stack,
  onAsk,
  onStackMerge,
}: {
  view: PullRequestView
  data?: PullRequestPanelData
  stack?: PrStackEntry[]
  onAsk?: (text: string) => void
  /** A merge that takes PRs below this one along was handed to GitHub: those PRs (this one too). */
  onStackMerge?: (urls: string[]) => void
}): { actions: ReactNode; note: ReactNode } {
  const [method, setMethod] = useMergeMethod(view.mergeMethods)
  const [busy, setBusy] = useState<'merge' | 'ready'>()
  const [error, setError] = useState<string>()
  // A new head (a push) or state clears an error about the old one.
  useEffect(() => setError(undefined), [view.headSha, view.state])
  const refresh = data?.refresh
  const stackBusy = stack?.find((p) => p.current)?.merging
  // Nothing to decide for a draft, a merge under way or one GitHub makes by itself: no line, and no reads while it computes.
  const deciding = view.state === 'open' && !view.draft && !stackBusy && !view.autoMerge
  const readiness = mergeReadiness(mergeFactsOf(view, stack))
  const waited = useRecheck(deciding && readiness.state === 'checking', `${view.url} ${view.headSha}`, refresh)
  if (view.state !== 'open') return { actions: null, note: null }
  const run = async (kind: 'merge' | 'ready', f: () => Promise<void>) => {
    setBusy(kind)
    setError(undefined)
    try {
      await f()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong')
      // What stopped it shows on the button once GitHub is read again; its mergeability can lag the refusal by a few seconds.
      if (kind === 'merge' && refresh) {
        refresh()
        window.setTimeout(refresh, 4_000)
      }
    } finally {
      setBusy(undefined)
    }
  }
  const merging = stackMerge(stack)
  const action = view.draft ? (
    data?.markReady && <ReadyButton busy={busy === 'ready'} onClick={() => void run('ready', data.markReady!)} />
  ) : stackBusy ? (
    <StackMerging />
  ) : (
    nextStep({ view, data: tellingStackMerge(data, merging, onStackMerge), onAsk, method, setMethod, busy, run, merging, readiness, waited })
  )
  return {
    actions: (action || data?.error) && (
      <div className="ml-auto flex shrink-0 items-center gap-1.5 pr-[1px]">
        {data?.error && (
          <Tip label={`Could not refresh from GitHub: ${data.error}`}>
            <CircleAlertIcon className="size-3.5 text-red-600 dark:text-red-400" aria-label={data.error} />
          </Tip>
        )}
        {action}
      </div>
    ),
    note: <MergeNote error={error} readiness={deciding ? readiness : undefined} waited={waited} />,
  }
}

const refs = (numbers: number[]) => numbers.map((n) => `#${n}`).join(', ')

/**
 * Why the merge button is not green, in a line: the PRs in the way and why, or that GitHub is still computing it. Above it, in red,
 * why GitHub refused a merge that was tried. Nothing when the merge can go.
 */
export function MergeNote({ error, readiness, waited, className = 'mt-2 items-end pr-[1px] text-right' }: { error?: string; readiness?: MergeReadiness; waited?: boolean; className?: string }) {
  const hard = readiness?.blockers.some((b) => b.hard)
  const line = 'flex min-w-0 items-start gap-1.5'
  const blocked = readiness?.blockers.length ? (
    <p className={`${line} text-muted-foreground`} data-testid="merge-blocked">
      <CircleAlertIcon className={`mt-px size-3.5 shrink-0 ${hard ? 'text-red-600 dark:text-red-400' : 'text-amber-600 dark:text-amber-400'}`} />
      <span className="min-w-0">
        {readiness.blockers.map((b) => b.label).join(' · ')}
        {!hard && ' (not required to merge)'}
      </span>
    </p>
  ) : readiness?.checking.length ? (
    <p className={`${line} text-muted-foreground`} data-testid="merge-checking">
      {!waited && <LoaderIcon className="mt-px size-3.5 shrink-0 animate-spin" />}
      <span className="min-w-0">{waited ? `GitHub has not said yet whether ${refs(readiness.checking)} can merge` : `Checking whether ${refs(readiness.checking)} can merge`}</span>
    </p>
  ) : null
  if (!error && !blocked) return null
  return (
    <div className={`flex flex-col gap-1 text-xs text-pretty ${className}`}>
      {error && (
        <p role="alert" className={`${line} text-red-600 dark:text-red-400`} data-testid="merge-error">
          <CircleXIcon className="mt-px size-3.5 shrink-0" />
          <span className="min-w-0">{error}</span>
        </p>
      )}
      {blocked}
    </div>
  )
}

type Step = {
  view: PullRequestView
  data?: PullRequestPanelData
  onAsk?: (text: string) => void
  method: MergeMethod
  setMethod: (m: MergeMethod) => void
  busy?: 'merge' | 'ready'
  run: (kind: 'merge' | 'ready', f: () => Promise<void>) => Promise<void>
  merging: StackMerge
  readiness: MergeReadiness
  /** GitHub still has not computed a PR's mergeability after the extra reads: the merge may be tried. */
  waited: boolean
}

/** A draft's next step, as on GitHub: mark it ready for review. */
function ReadyButton({ busy, onClick }: { busy: boolean; onClick: () => void }) {
  return (
    <Button size="xs" variant="outline" className={ACTION_BUTTON} disabled={busy} onClick={onClick}>
      {busy ? <LoaderIcon className="animate-spin" /> : <GitPullRequestArrowIcon />}
      Ready for review
    </Button>
  )
}

/** How long PRs a stack merge takes along show as merging at most, when no read shows them merged sooner. */
const STACK_MERGE_WAIT_MS = 3 * 60_000

/**
 * What merging the shown PR takes with it. GitHub merges a PR of a stack together with every open PR below it, so from the top one
 * merge lands the whole stack; from the middle, the PRs up to it. `stack` is GitHub's (a PR on another PR's branch by hand is in
 * none), so this never promises a stack merge GitHub would not make. `urls`: the PRs it merges, this one included.
 */
type StackMerge = { count: number; whole: boolean; urls: string[] }
export function stackMerge(stack?: PrStackEntry[]): StackMerge {
  const at = stack?.findIndex((p) => p.current) ?? -1
  if (!stack || at < 0) return { count: 1, whole: false, urls: [] }
  const open = (p: PrStackEntry) => p.current || p.state === 'open' || p.state === undefined
  const downstack = stack.slice(0, at + 1).filter(open)
  return { count: downstack.length, whole: downstack.length > 1 && stack.filter(open).length === downstack.length, urls: downstack.map((p) => p.url) }
}

/** `data` whose merge, when it takes PRs below along, says which once GitHub has it (`onStackMerge`). */
function tellingStackMerge(data: PullRequestPanelData | undefined, merging: StackMerge, onStackMerge?: (urls: string[]) => void): PullRequestPanelData | undefined {
  const merge = data?.merge
  if (!merge || merging.count < 2) return data
  return {
    ...data,
    merge: async (method, sha) => {
      await merge(method, sha)
      onStackMerge?.(merging.urls)
    },
  }
}

/** In place of the merge button while GitHub merges the stack this PR is in. */
function StackMerging() {
  return (
    <span className="flex h-7 items-center gap-1.5 px-1 text-[13px] text-muted-foreground">
      <LoaderIcon className="size-3.5 animate-spin" />
      Merging stack
    </span>
  )
}

const FIX: Record<MergeFix, { label: string; icon: ReactNode }> = {
  conflicts: { label: 'Resolve conflicts', icon: <GitCompareArrowsIcon /> },
  update: { label: 'Update branch', icon: <RefreshCwIcon /> },
  checks: { label: 'Fix checks', icon: <WrenchIcon /> },
}
const FIX_ORDER: MergeFix[] = ['conflicts', 'update', 'checks']

/** The buttons for the PR's next step: the ones that ask the worker to unblock it, then the merge, green only when it can go now. */
function nextStep({ view, data, onAsk, method, setMethod, busy, run, merging, readiness, waited }: Step): ReactNode {
  const { merge } = data ?? {}
  const hard = readiness.blockers.some((b) => b.hard)
  const conflict = readiness.blockers.find((b) => b.reason === 'conflict')
  // A conflicting PR cannot merge at all: hide the disabled merge button and show only "Resolve conflicts".
  if (conflict) {
    if (!onAsk) return null
    return (
      <Button size="xs" className={`${ACTION_BUTTON} ${BLOCKER_BUTTON}`} onClick={() => onAsk(fixRequest(conflict, view.number))}>
        {FIX.conflicts.icon}
        {FIX.conflicts.label}
      </Button>
    )
  }
  // GitHub merges it once its checks pass (a merge behind the base turns this on after bringing the base in).
  if (view.autoMerge)
    return (
      <span className="flex h-7 items-center gap-1.5 px-1 text-[13px] text-muted-foreground">
        <LoaderIcon className="size-3.5 animate-spin" />
        Merges when checks pass
      </span>
    )
  // One button per kind of fix, for the lowest PR that needs it: the worker fixes a stack from the bottom up.
  const fixes = onAsk ? FIX_ORDER.flatMap((fix) => readiness.blockers.find((b) => b.fix === fix) ?? []) : []
  if (!fixes.length && !merge) return null
  // Behind the base is no step of its own for a PR that stands alone: the merge brings the base in first when the repository requires it.
  return (
    <>
      {fixes.map((b) => (
        <Button key={b.fix} size="xs" className={`${ACTION_BUTTON} ${BLOCKER_BUTTON}`} onClick={() => onAsk!(fixRequest(b, view.number))}>
          {FIX[b.fix!].icon}
          {FIX[b.fix!].label}
        </Button>
      ))}
      {merge && (
        <MergeButton
          view={view}
          method={method}
          setMethod={setMethod}
          merging={merging}
          busy={busy}
          ready={readiness.state === 'ready'}
          checking={readiness.state === 'checking' && !waited}
          disabled={hard || (readiness.state === 'checking' && !waited)}
          onMerge={() => void run('merge', () => merge(method, view.headSha))}
        />
      )}
    </>
  )
}

/** A section GitHub did not return (rate limit, outage), with a retry. */
function Unavailable({ section, onRetry }: { section: PullRequestSection; onRetry?: () => void }) {
  return (
    <EmptyState face="sad" title={`Couldn't load ${section} from GitHub`}>
      {onRetry && (
        <Button size="sm" variant="outline" onClick={onRetry}>
          Try again
        </Button>
      )}
    </EmptyState>
  )
}

/** "4", or "1 failing" in red, or "2 running": the Checks tab's count. */
function ChecksCount({ checks }: { checks: PullRequestView['checks'] }) {
  if (checks.failed) return <span className="text-red-600 tabular-nums dark:text-red-400">{checks.failed}</span>
  return <span className="text-muted-foreground tabular-nums">{checks.total}</span>
}

const CHECK_ICON = {
  pass: <CircleCheckIcon className="size-3.5 text-emerald-600 dark:text-emerald-400" />,
  fail: <CircleXIcon className="size-3.5 text-red-600 dark:text-red-400" />,
  pending: <LoaderIcon className="size-3.5 animate-spin text-amber-600 dark:text-amber-400" />,
  skip: <CircleMinusIcon aria-label="Skipped" className="size-3.5 text-muted-foreground/60" />,
}

/** Every check on the head commit, failing first: its outcome, its name, what it said; a row opens its log on GitHub. */
function Checks({ view }: { view: PullRequestView }) {
  return (
    <ul className="divide-y border-b">
      {view.checks.runs.map((c, i) => {
        const row = (
          <>
            {CHECK_ICON[c.outcome]}
            <span className={`shrink-0 ${c.outcome === 'skip' ? 'text-muted-foreground' : ''}`}>{c.name}</span>
            {c.summary && <span className="min-w-0 truncate text-xs text-muted-foreground">{c.summary}</span>}
            {c.url && <ExternalLinkIcon className="ml-auto size-3 shrink-0 text-muted-foreground" />}
          </>
        )
        const box = 'flex items-center gap-2 p-(--details-text)'
        return (
          <li key={`${c.name}-${i}`}>
            {c.url ? (
              <a href={c.url} target="_blank" rel="noreferrer" className={`${box} hover:bg-foreground/[0.04]`}>
                {row}
              </a>
            ) : (
              <div className={box}>{row}</div>
            )}
          </li>
        )
      })}
    </ul>
  )
}

/**
 * The merge button, its method behind the chevron (remembered per browser). One click merges; it spins until GitHub has merged. Green
 * only when `ready`; otherwise grey, and `disabled` when GitHub would refuse the merge or has not said yet (`checking`).
 */
function MergeButton({
  view,
  method,
  setMethod,
  merging,
  busy,
  ready,
  checking,
  disabled,
  onMerge,
}: {
  view: PullRequestView
  method: MergeMethod
  setMethod: (m: MergeMethod) => void
  merging: StackMerge
  busy?: 'merge' | 'ready'
  ready: boolean
  checking?: boolean
  disabled?: boolean
  onMerge: () => void
}) {
  const variant = ready ? 'default' : 'outline'
  return (
    <div className="flex items-center">
      <Button size="xs" variant={variant} data-ready={ready} className={`${ACTION_BUTTON} rounded-r-none ${ready ? MERGE_BUTTON : ''}`} disabled={busy !== undefined || disabled} onClick={onMerge}>
        {busy === 'merge' || checking ? <LoaderIcon className="animate-spin" /> : <GitMergeIcon />}
        {merging.count < 2 ? METHOD_BUTTON[method] : merging.whole ? 'Merge stack' : `Merge ${merging.count} PRs`}
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              size="xs"
              variant={variant}
              className={`h-7 rounded-l-none px-2 ${ready ? `border-l border-l-white/25 ${MERGE_BUTTON}` : '-ml-px'}`}
              disabled={busy !== undefined}
              aria-label="Merge method"
            />
          }
        >
          <ChevronDownIcon />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-max">
          <DropdownMenuGroup>
            <DropdownMenuLabel>Merge method</DropdownMenuLabel>
            <DropdownMenuRadioGroup value={method} onValueChange={(v) => setMethod(v as MergeMethod)}>
              {view.mergeMethods.map((m) => (
                <DropdownMenuRadioItem key={m} value={m}>
                  {METHOD_LABEL[m]}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

/**
 * One line of who and where under the title, in place of a properties block: the author, base ← head (the head copyable), then
 * the size. It wraps at narrow widths; the branch chips truncate.
 */
function PrMeta({ view }: { view: PullRequestView }) {
  const opened = new Date(view.createdAt)
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const t = window.setTimeout(() => setCopied(false), 1500)
    return () => window.clearTimeout(t)
  }, [copied])
  return (
    <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-muted-foreground">
      <span className="flex min-w-0 items-center" title={`Opened ${opened.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}`}>
        <Person login={view.author.login} avatarUrl={view.author.avatarUrl} />
      </span>
      <span className="flex min-w-0 items-center gap-1">
        <Branch name={view.baseRef} />
        <ArrowLeftIcon className="size-3 shrink-0" aria-label="from" />
        <Branch name={view.headRef} />
        <Tip label={copied ? 'Copied' : 'Copy branch name'}>
          <Button
            variant="ghost"
            size="icon-xs"
            className="size-6 shrink-0 text-muted-foreground hover:text-foreground"
            aria-label="Copy branch name"
            onClick={() => void navigator.clipboard.writeText(view.headRef).then(() => setCopied(true))}
          >
            {copied ? <CheckIcon /> : <CopyIcon />}
          </Button>
        </Tip>
      </span>
      <span className="flex items-center gap-2 tabular-nums">
        {view.changedFiles} {view.changedFiles === 1 ? 'file' : 'files'}
        <Stat additions={view.additions} deletions={view.deletions} />
      </span>
    </div>
  )
}

/** A branch name in mono on a faint fill, truncated when the line runs out of room. */
function Branch({ name }: { name: string }) {
  return (
    <span className="min-w-0 truncate rounded-(--control-radius) bg-foreground/[0.05] px-1.5 py-0.5 font-mono text-xs text-foreground/80" title={name}>
      {name}
    </span>
  )
}

/** The description, its sections collapsible. */
function Overview({ view }: { view: PullRequestView }) {
  const sections = useMemo(() => descriptionSections(view.body), [view.body])
  return (
    <div>
      <div className="p-(--details-text) [&>:first-child]:mt-0 [&>:last-child]:mb-0 [&>:last-child>:last-child]:mb-0">
        {sections.length === 0 ? (
          <p className="text-muted-foreground">No description.</p>
        ) : (
          sections.map((s, i) => (s.title ? <Collapsible key={i} title={s.title} body={s.body} /> : <AgentMarkdown key={i} className="mb-4 text-sm" children={s.body} />))
        )}
      </div>
    </div>
  )
}

/**
 * The GitHub stack this PR is in, top first and bottom last (as `gh stack` draws it), as dots on one vertical line: each PR's dot in its
 * state's colour (pulsing violet while a stack merge takes it along), its number and title; the one shown is in the foreground, the others
 * are muted rows that bring theirs into this tab. A PR of the stack the session does not follow opens on GitHub instead (Dorks reads only
 * the PRs a session follows).
 */
function StackList({ stack, issues, onOpenPr }: { stack: PrStackEntry[]; issues?: Map<number, string>; onOpenPr?: (url: string) => void }) {
  return (
    <section aria-label="Stack" className="mt-4">
      <h3 className="mb-1 text-xs font-normal text-muted-foreground">Stack</h3>
      <ol className="-mx-1.5 flex flex-col">
        {[...stack].reverse().map((p, i) => {
          const { className, label } = p.merging ? prStatus('merged') : prStatus(p.state, p.draft)
          const stateLabel = p.merging ? 'Merging' : label
          const ref = p.number ? `#${p.number}` : 'PR'
          // What keeps it from merging (a conflict, failing checks), which also holds back every PR above it.
          const issue = p.number && p.state === 'open' && !p.merging ? issues?.get(p.number) : undefined
          const row = (
            <>
              <span aria-hidden className="relative flex w-3 shrink-0 justify-center self-stretch">
                {i > 0 && <span className="absolute top-0 bottom-1/2 w-px bg-foreground/15" />}
                {i < stack.length - 1 && <span className="absolute top-1/2 bottom-0 w-px bg-foreground/15" />}
                <span className={`relative my-auto size-2 rounded-full bg-current ${className} ${p.current ? 'ring-2 ring-current/25' : ''} ${p.merging ? 'animate-pulse' : ''}`} />
              </span>
              <span className={`shrink-0 tabular-nums ${p.current ? 'text-foreground' : ''}`}>{ref}</span>
              <span className={`min-w-0 truncate ${p.current ? 'text-foreground' : ''}`}>{p.title}</span>
              <span className="sr-only">{stateLabel}</span>
              <StackRowTail issue={issue} unfollowed={p.unfollowed} />
            </>
          )
          const rowClass =
            'flex h-7 w-full items-center gap-2 rounded-(--control-radius) px-1.5 text-left text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring'
          return (
            <li key={p.url}>
              {p.unfollowed ? (
                <a href={p.url} target="_blank" rel="noreferrer" className={rowClass} title="Open on GitHub">
                  {row}
                </a>
              ) : p.current || !onOpenPr ? (
                <div className="flex h-7 items-center gap-2 px-1.5 text-muted-foreground" aria-current={p.current || undefined}>
                  {row}
                </div>
              ) : (
                <button type="button" className={rowClass} onClick={() => onOpenPr(p.url)}>
                  {row}
                </button>
              )}
            </li>
          )
        })}
      </ol>
    </section>
  )
}

/** The right end of a stack row: what keeps the PR from merging, and the mark of a PR that opens on GitHub. */
function StackRowTail({ issue, unfollowed }: { issue?: string; unfollowed?: boolean }) {
  if (!issue && !unfollowed) return null
  return (
    <span className="ml-auto flex shrink-0 items-center gap-2 pl-2">
      {issue && <span className="text-xs text-red-600 dark:text-red-400">{issue}</span>}
      {unfollowed && <ExternalLinkIcon aria-label="Opens on GitHub" className="size-3 shrink-0" />}
    </span>
  )
}

function Person({ login, avatarUrl, size = 16 }: { login: string; avatarUrl?: string; size?: number }) {
  const [broken, setBroken] = useState(false)
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      {avatarUrl && !broken ? (
        <img src={avatarUrl} alt="" width={size} height={size} className="shrink-0 rounded-full bg-muted" style={{ width: size, height: size }} onError={() => setBroken(true)} />
      ) : (
        <span aria-hidden className="grid shrink-0 place-items-center rounded-full bg-muted text-[10px] leading-none text-muted-foreground uppercase" style={{ width: size, height: size }}>
          {login[0]}
        </span>
      )}
      <span className="truncate">{login}</span>
    </span>
  )
}

/** A description section under its heading, open by default, folded with the triangle like the reference. */
function Collapsible({ title, body }: { title: string; body: string }) {
  const [open, setOpen] = useState(true)
  return (
    <section className="mb-3">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="-ml-1 flex items-center gap-1 rounded-(--control-radius) px-1 py-1 text-muted-foreground hover:text-foreground"
      >
        <ChevronRightIcon className={`size-3.5 ${open ? 'rotate-90' : ''}`} />
        {title}
      </button>
      {open && body.trim() && <AgentMarkdown className="mt-1 mb-4 text-sm" children={body} />}
    </section>
  )
}

/** The description split at its headings (`#` to `###`), HTML comments dropped; the text before the first heading has no title. */
export function descriptionSections(body: string): { title?: string; body: string }[] {
  const text = body.replace(/<!--[\s\S]*?-->/g, '').trim()
  if (!text) return []
  const out: { title?: string; body: string }[] = []
  let current: { title?: string; lines: string[] } = { lines: [] }
  let fence = false
  for (const line of text.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence
    const h = !fence && /^#{1,3}\s+(.+?)\s*#*\s*$/.exec(line)
    if (h) {
      if (current.title || current.lines.join('').trim()) out.push({ title: current.title, body: current.lines.join('\n').trim() })
      current = { title: h[1], lines: [] }
    } else current.lines.push(line)
  }
  if (current.title || current.lines.join('').trim()) out.push({ title: current.title, body: current.lines.join('\n').trim() })
  return out
}

const REVIEW: Record<string, { text: string; className: string }> = {
  APPROVED: { text: 'approved', className: 'text-emerald-600 dark:text-emerald-400' },
  CHANGES_REQUESTED: { text: 'requested changes', className: 'text-red-600 dark:text-red-400' },
  COMMENTED: { text: 'reviewed', className: 'text-muted-foreground' },
  DISMISSED: { text: 'review dismissed', className: 'text-muted-foreground' },
}

/** The conversation, oldest first: comments, reviews and inline comments, split by full hairlines. */
function Comments({ view, now, onAsk }: { view: PullRequestView; now: number; onAsk?: (text: string) => void }) {
  if (view.comments.length === 0) return <EmptyState face="asleep" title="No comments yet" description="Comments and reviews on the pull request show up here." />
  return (
    <div>
      <ul className="divide-y border-b">
        {view.comments.map((c) => (
          <CommentRow key={c.id} comment={c} now={now} />
        ))}
      </ul>
      {onAsk && view.state === 'open' && (
        <div className="px-(--details-text) py-4">
          <Button size="sm" variant="outline" onClick={() => onAsk('Read the comments and reviews on the pull request, address them, push, and reply to each one.')}>
            Ask to address comments
          </Button>
        </div>
      )}
    </div>
  )
}

function CommentRow({ comment: c, now }: { comment: PullRequestComment; now: number }) {
  const review = c.reviewState ? REVIEW[c.reviewState] : undefined
  const body = c.body.replace(/<!--[\s\S]*?-->/g, '').trim()
  return (
    <li className="p-(--details-text)">
      <div className="flex items-center gap-1.5 text-xs">
        <Person login={c.author.login} avatarUrl={c.author.avatarUrl} />
        {review && <span className={review.className}>{review.text}</span>}
        <a href={c.url} target="_blank" rel="noreferrer" className="ml-auto shrink-0 text-muted-foreground tabular-nums hover:text-foreground hover:underline">
          {ago(c.createdAt, now)}
        </a>
      </div>
      {c.path && (
        <div className="mt-1.5 truncate font-mono text-xs text-muted-foreground" title={c.path}>
          {c.path}
          {c.line ? `:${c.line}` : ''}
        </div>
      )}
      {body && <AgentMarkdown className="mt-1.5 text-sm" children={body} />}
    </li>
  )
}

function FileList({ changes, open, wrap = false, onToggle, unavailable }: { changes: FileChange[]; open?: Set<string>; wrap?: boolean; onToggle?: (path: string) => void; unavailable?: ReactNode }) {
  if (unavailable && changes.length === 0) return unavailable
  const [own, setOwn] = useState<Set<string>>(() => new Set())
  const opened = open ?? own
  const toggle =
    onToggle ??
    ((path: string) =>
      setOwn((current) => {
        const next = new Set(current)
        if (!next.delete(path)) next.add(path)
        return next
      }))
  if (changes.length === 0) return <EmptyState face="asleep" title="No changes yet" description="Files the agent edits show up here, with their diff stats." />
  return (
    <ul className="divide-y border-b">
      {changes.map((c) => (
        <ChangeRow key={c.path} change={c} open={opened.has(c.path)} onToggle={() => toggle(c.path)} wrap={wrap} />
      ))}
    </ul>
  )
}

/** One changed file: its path and stats, and with a patch, a toggle that opens the diff below it (Pierre diffs, unified, no header of its own). */
function ChangeRow({ change: c, open, onToggle, wrap }: { change: FileChange; open: boolean; onToggle: () => void; wrap: boolean }) {
  const slash = c.path.lastIndexOf('/')
  const row = (
    <>
      {/* Without a patch the chevron's slot stays, so every path starts on the same x. */}
      <ChevronRightIcon className={`size-3.5 shrink-0 text-muted-foreground ${c.patch ? '' : 'invisible'} ${open ? 'rotate-90' : ''}`} />
      <span className="min-w-0 flex-1 truncate" title={c.path}>
        <span className="text-muted-foreground">{c.path.slice(0, slash + 1)}</span>
        {c.path.slice(slash + 1)}
      </span>
      <Stat additions={c.additions} deletions={c.deletions} />
    </>
  )
  const box = 'flex w-full items-center gap-2 p-(--details-text) text-left font-mono text-xs'
  return (
    <li>
      {c.patch ? (
        <button type="button" aria-expanded={open} className={`${box} hover:bg-foreground/[0.04]`} onClick={onToggle}>
          {row}
        </button>
      ) : (
        <div className={box}>{row}</div>
      )}
      {open && c.patch && <LazyPatch patch={c.patch} wrap={wrap} />}
    </li>
  )
}

/** The nearest ancestor that scrolls vertically, or the viewport. */
function scroller(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) if (/(auto|scroll)/.test(getComputedStyle(p).overflowY)) return p
  return null
}

/** Diff lines are 20px; a collapsed run of unmodified lines takes about two. */
const DIFF_LINE_PX = 20

/**
 * A file's diff, built only once it comes within a screen or so of the view (and kept after), so a PR with dozens of files paints
 * the ones in sight at once instead of building every diff first. Until then a block of about its height holds its place.
 */
function LazyPatch({ patch, wrap }: { patch: string; wrap: boolean }) {
  const { resolvedTheme } = useTheme()
  const ref = useRef<HTMLDivElement>(null)
  const [near, setNear] = useState(false)
  useEffect(() => {
    const el = ref.current
    if (near || !el) return
    // Measured against the panel's own scroller: against the window, its clipping would hide the margin and build only what is in sight.
    const io = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && setNear(true), { root: scroller(el), rootMargin: '1200px 0px' })
    io.observe(el)
    return () => io.disconnect()
  }, [near])
  if (!near) {
    const lines = patch.split('\n').filter((l) => !l.startsWith('---') && !l.startsWith('+++')).length
    return <div ref={ref} className="border-t" style={{ height: lines * DIFF_LINE_PX }} />
  }
  return (
    <PatchDiff
      patch={patch}
      data-selectable
      className="block border-t [--diffs-bg:var(--background)] [--diffs-font-size:12px] [--diffs-line-height:20px] [--diffs-font-family:var(--font-mono)] [--diffs-header-font-family:var(--font-sans)]"
      options={{ diffStyle: 'unified', disableFileHeader: true, overflow: wrap ? 'wrap' : 'scroll', themeType: resolvedTheme === 'dark' ? 'dark' : 'light' }}
    />
  )
}

/** "now", "5m ago", "2h ago", "3d ago". */
function ago(at: number, now: number) {
  const m = Math.floor((now - at) / 60_000)
  if (m < 1) return 'now'
  if (m < 60) return `${m}m ago`
  const h = Math.floor(m / 60)
  return h < 24 ? `${h}h ago` : `${Math.floor(h / 24)}d ago`
}

function useNow() {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 60_000)
    return () => window.clearInterval(t)
  }, [])
  return now
}

function PrVerificationStatus({ view, runs }: { view: PullRequestView; runs?: VerificationRun[] }) {
  // A different PR in the same repository may have its own verification in this chat.
  const relevant = runs?.filter((run) => !run.draft && run.repo?.toLowerCase() === view.repo.toLowerCase())
  const current = relevant?.findLast((run) => run.headSha === view.headSha)
  const previous = current ?? relevant?.findLast((run) => run.branch === view.headRef)
  if (!previous) return null
  const state = current ? runState(current) : { label: 'Current Commit Needs Verification', className: 'text-muted-foreground' }
  return (
    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 border-b py-2 pl-(--details-text) pr-(--details-edge) text-sm">
      <span className={state.className}>{state.label}</span>
      <code className="text-xs text-muted-foreground">{view.headSha.slice(0, 7)}</code>
      {previous.checkUrl && (
        <a className="ml-auto text-xs underline underline-offset-2" href={previous.checkUrl} target="_blank" rel="noreferrer">
          {current ? 'View GitHub Check' : 'View Previous Check'}
        </a>
      )}
    </div>
  )
}
