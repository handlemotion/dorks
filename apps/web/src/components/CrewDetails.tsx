import { useNavigate } from '@tanstack/react-router'
import { useDorks, usePullRequest } from '@dorks/client/react'
import { ChevronRightIcon, PanelLeftIcon } from 'lucide-react'
import { Button } from '@dorks/ui/button'
import { DorkLoader } from '@dorks/ui/dork-loader'
import type { IndexPr } from './chat-details/prStack'
import { BAR_BUTTON } from './PreviewBrowser'
import { PrIcon, prStatus } from './PrStatus'
import { requestPullRequest } from './ChatDetails'
import type { DorkView } from './SessionChat'
import { DorkProfile, PROFILE_ROW, ProfileSection } from './DorkProfile'
import { Tip } from './Tip'
import { openExternal } from '../lib/desktop'

type Worker = NonNullable<ReturnType<typeof useDorks>>[number]

const prNumber = (url: string) => Number(/\/pull\/(\d+)/.exec(url)?.[1]) || undefined
const repoOf = (url: string) => /github\.com\/([^/]+\/[^/]+)\/pull\//.exec(url)?.[1]

/**
 * A worker the dork's thread asked to open (a crew line in its chat), by dork. The desktop opens a worker as its own chat (its
 * sidebar row does the same); this queue is the phone's way in, which keeps its own crew view.
 */
const askedWorker = new Map<string, string>()

/** Asks to open a worker of a dork (docs/crew.md). */
export function requestWorker(dorkId: string, workerId: string) {
  askedWorker.set(dorkId, workerId)
}

/**
 * A dork's details (docs/crew.md): one panel, no tabs, beside its thread in the same card. Top to bottom: what it runs on (model,
 * usage), its routines, what it set up for itself, then the pull requests its workers opened. Its workers are not listed here: the
 * sidebar lists them under the dork's ball. A pull request opens in the chat of the worker that owns it, on that PR's tab; a dork's
 * chat has no PR tabs of its own. Narrower than Chat details (layout.tsx).
 */
export function CrewDetails({ dork, onClose, onAsk }: { dork: DorkView; onClose?: () => void; onAsk?: (text: string) => void }) {
  const all = useDorks(false)
  const archived = useDorks(true)
  // Its PRs come from every session of the crew: the dork's own, each worker's (all of them, not only its latest), archived workers' too.
  const crew: Worker[] = [...(all ?? []), ...(archived ?? [])].filter((d) => d.parentId === dork.id)
  const { prs, ownerOf } = crewPrs([...crew, dork])
  const navigate = useNavigate()
  const openPr = (url: string) => {
    const owner = ownerOf(url)
    // A PR the dork itself opened, or one no session lists any more, has no worker chat to open in: GitHub.
    if (!owner || owner.id === dork.id) return openExternal(url)
    requestPullRequest(owner.id, url)
    void navigate({ to: '/dorks', search: { dork: owner.id } })
  }
  return (
    <aside aria-label="Dork details" data-details-panel data-dork-details className="flex h-full min-h-0 min-w-0 flex-col border-l border-border [--details-edge:10px] [--details-text:18px]">
      {/* 48px like Chat details' bar, with its hide button at the same spot; one panel, so a title instead of tabs. */}
      <div data-tauri-drag-region="deep" className="flex h-12 min-w-0 shrink-0 items-center gap-0.5 border-b border-border pr-(--details-edge) pl-(--details-text)">
        <h2 className="min-w-0 flex-1 truncate text-sm font-medium">Details</h2>
        {onClose && (
          <Tip label="Hide dork details">
            <Button variant="ghost" size="icon-sm" className={`shrink-0 ${BAR_BUTTON} size-7!`} aria-label="Hide dork details" onClick={onClose}>
              <PanelLeftIcon className="rotate-180" />
            </Button>
          </Tip>
        )}
      </div>
      <DorkProfile dork={dork} onAsk={onAsk} pullRequests={<CrewPullRequests prs={prs} ownerOf={ownerOf} loading={all === undefined} onOpen={openPr} />} />
    </aside>
  )
}

/** The last section of a dork's Details: every pull request its workers opened, open ones first, each its status, CI and title. */
function CrewPullRequests({ prs, ownerOf, loading, onOpen }: { prs: IndexPr[]; ownerOf: (url: string) => Worker | undefined; loading: boolean; onOpen: (url: string) => void }) {
  const rank = (p: IndexPr) => (p.state === 'open' || !p.state ? 0 : 1)
  const sorted = [...prs].sort((a, b) => rank(a) - rank(b))
  return (
    <ProfileSection title="Pull requests">
      {sorted.length ? (
        sorted.map((p) => <CrewPrRow key={p.url} pr={p} owner={ownerOf(p.url)} onOpen={() => onOpen(p.url)} />)
      ) : (
        <div className={PROFILE_ROW}>{loading ? <DorkLoader size={24} label="Loading pull requests" /> : <span className="truncate text-sm text-muted-foreground">None yet</span>}</div>
      )}
    </ProfileSection>
  )
}

/** One PR: its state icon, title, then repository, number and CI (read live while it is open, as its tab does). */
function CrewPrRow({ pr, owner, onOpen }: { pr: IndexPr; owner?: Worker; onOpen: () => void }) {
  const open = pr.state === 'open' || !pr.state
  const live = usePullRequest(owner?.id ?? '', open && owner ? pr.url : undefined)
  const status = prStatus(pr.state, pr.draft)
  const checks = live.data?.checks
  const ci = !open || !checks || !checks.total ? undefined : checks.failed ? 'fail' : checks.pending ? 'pending' : 'pass'
  return (
    <button
      type="button"
      onClick={onOpen}
      title={owner ? `Open in ${owner.title}` : pr.url}
      data-pr={pr.state}
      className={`${PROFILE_ROW} text-left outline-none hover:bg-foreground/[0.03] focus-visible:bg-foreground/[0.05]`}
    >
      <PrIcon state={pr.state} draft={pr.draft} className="shrink-0" />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-sm">{pr.title}</span>
        <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
          <span className={status.className}>{status.label}</span>
          <span className="truncate tabular-nums">
            {pr.repo ? `${pr.repo} ` : ''}#{pr.number}
          </span>
          {ci && (
            <span data-ci={ci} className={CI_CLASS[ci]}>
              {CI_LABEL(ci, checks!)}
            </span>
          )}
        </span>
      </span>
      <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
    </button>
  )
}

const CI_CLASS = { pass: 'shrink-0 text-emerald-600 dark:text-emerald-400', fail: 'shrink-0 text-red-600 dark:text-red-400', pending: 'shrink-0 text-amber-600 dark:text-amber-400' }
const CI_LABEL = (ci: keyof typeof CI_CLASS, c: { failed: number; pending: number }) => (ci === 'fail' ? `· ${c.failed} failing` : ci === 'pending' ? '· Checks running' : '· Checks pass')

/**
 * The crew's pull requests, one per PR (two workers can hold the same one, when one picked up another's): every PR each session lists
 * (its `prs`, else its headline), by repository and number, and the session that owns each (a live worker's over an archived one's).
 */
export function crewPrs(crew: Worker[]): { prs: IndexPr[]; ownerOf: (url: string) => Worker | undefined } {
  const byUrl = new Map<string, { pr: IndexPr; owner: Worker }>()
  for (const s of crew) {
    const listed = s.prs?.length ? s.prs : s.prUrl ? [{ url: s.prUrl, title: undefined, repo: repoOf(s.prUrl), number: prNumber(s.prUrl), state: s.prState }] : []
    for (const p of listed) {
      if (byUrl.has(p.url)) continue
      const title = p.title ?? (s.prUrl === p.url ? s.title : `Pull request #${p.number ?? prNumber(p.url)}`)
      byUrl.set(p.url, { pr: { url: p.url, title, repo: p.repo ?? repoOf(p.url), number: p.number ?? prNumber(p.url), state: p.state, depth: 0 }, owner: s })
    }
  }
  const prs = [...byUrl.values()].map((e) => e.pr).sort((a, b) => (a.repo ?? '').localeCompare(b.repo ?? '') || (a.number ?? 0) - (b.number ?? 0))
  return { prs, ownerOf: (url) => byUrl.get(url)?.owner }
}
