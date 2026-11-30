import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useDork, useDorks, useDorksClient, usePullRequest } from '@dorks/client/react'
import { ArchiveIcon, ChevronDownIcon, LayersIcon, Maximize2Icon, PanelLeftIcon, PlusIcon, SearchIcon, SquareIcon, UsersIcon, XIcon } from 'lucide-react'
import { Button } from '@dorks/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@dorks/ui/collapsible'
import { Tabs, TabsContent, TabsList } from '@dorks/ui/tabs'
import { toast } from 'sonner'
import { Artifacts } from './chat-details/Artifacts'
import { NewTab } from './chat-details/NewTab'
import type { IndexPr } from './chat-details/prStack'
import type { Artifact } from './chat-details/types'
import { useOpenTabs, type TabsConfig } from './chat-details/useOpenTabs'
import { EmptyState } from './EmptyState'
import { DorkIcon, dorkIconState } from './DorkIcon'
import { BAR_BUTTON, PreviewBrowser, type PreviewServer } from './PreviewBrowser'
import { PrIcon, prStatus } from './PrStatus'
import { PullRequestPanel, type PullRequestPanelData } from './PullRequestPanel'
import { OpenTab } from './ChatDetails'
import { SessionChat, type DorkView } from './SessionChat'
import { Tip } from './Tip'
import { setDraft } from '../lib/draft'
import { THUMB_WIDTH } from '../lib/images'
import { ago } from '../lib/time'

type Worker = NonNullable<ReturnType<typeof useDorks>>[number]
type CrewPanel = 'sessions' | 'artifacts'
/** An open tab: a panel, a worker's pull request (by url) or a New tab, as in Chat details. */
type CrewTabKey = CrewPanel | `pr:${string}` | `new:${string}`

const CREW_PANELS: CrewPanel[] = ['sessions', 'artifacts']
const CREW_LABEL: Record<CrewPanel, string> = { sessions: 'Sessions', artifacts: 'Artifacts' }
const CREW_ICON: Record<CrewPanel, ReactNode> = { sessions: <UsersIcon />, artifacts: <LayersIcon /> }
/** A dork opens its details on Sessions and Artifacts; each worker's PR gets its tab as it opens. Remembered per dork. */
const CREW_TABS: TabsConfig<CrewTabKey> = {
  storageKey: 'dorks.crew-details-tabs.',
  panels: CREW_PANELS,
  initial: () => ({ keys: ['sessions', 'artifacts'], selected: 'sessions' }),
}

const STATE_LABEL: Record<string, string> = { creating: 'Starting', working: 'Working', waking: 'Waking', idle: 'Done', sleeping: 'Asleep', error: 'Failed' }
const prNumber = (url: string) => Number(/\/pull\/(\d+)/.exec(url)?.[1]) || undefined
const repoOf = (url: string) => /github\.com\/([^/]+\/[^/]+)\/pull\//.exec(url)?.[1]

/** A dork's open worker, remembered per dork for the page's life (switching tabs or chats keeps it). */
const openWorker = new Map<string, string>()

/**
 * A dork's details (docs/crew.md): what its crew is doing, instead of one session's work. Tabs work as in Chat details (each closable,
 * "+" for a New tab, an index that reopens any of them), over the crew's own panels: Sessions (its workers; one opens in place, with
 * its own chat), Artifacts (everything the crew produced) and one tab per pull request a worker opened, the PR view alone (no local
 * changes: a dork writes no code). No Files or Computer: those are a coding session's. Same 48px bar and 6px tabs as Chat details.
 */
export function CrewDetails({ dork, onClose, onAsk }: { dork: DorkView; onClose?: () => void; onAsk?: (text: string) => void }) {
  const all = useDorks(false)
  const archived = useDorks(true)
  const workers = (all ?? []).filter((d) => d.parentId === dork.id)
  // Its PRs come from every session of the crew: the dork's own, each worker's (all of them, not only its latest), archived workers' too.
  const crew: Worker[] = [...workers, ...(archived ?? []).filter((d) => d.parentId === dork.id), dork]
  const { actions } = useDorksClient()
  const tabs = useOpenTabs<CrewTabKey>(dork.id, CREW_TABS)
  const { prs, ownerOf } = crewPrs(crew)
  const stateOf = (url: string) => prs.find((p) => p.url === url)?.state
  // Every PR a worker opens gets its tab, once: one the owner closed stays closed, and opens again from a New tab.
  const prKey = prs.map((p) => p.url).join(' ')
  const { openNewPrs } = tabs
  useEffect(() => {
    if (all !== undefined) openNewPrs(prKey ? prKey.split(' ') : [])
  }, [all, prKey, openNewPrs])
  const [open, setOpenState] = useState<string | undefined>(() => openWorker.get(dork.id))
  const setOpen = (id: string | undefined) => {
    if (id) openWorker.set(dork.id, id)
    else openWorker.delete(dork.id)
    setOpenState(id)
  }
  const [preview, setPreview] = useState<string>()
  const { artifacts, previews } = crewArtifacts(dork, workers, actions.imageUrl)

  const label = (key: CrewTabKey): { icon: ReactNode; text: ReactNode; title: string } => {
    if (key.startsWith('new:')) return { icon: <SearchIcon />, text: 'New tab', title: 'New tab' }
    if (key.startsWith('pr:')) {
      const url = key.slice(3)
      const pr = prs.find((p) => p.url === url)
      const number = prNumber(url)
      const text = number ? `#${number}` : 'Pull request'
      return { icon: <PrIcon state={pr?.state} />, text: <span className="tabular-nums">{text}</span>, title: pr?.title ?? text }
    }
    const panel = key as CrewPanel
    if (panel === 'sessions')
      return {
        icon: CREW_ICON.sessions,
        text: (
          <>
            Sessions
            {workers.length > 0 && <span className="ml-1.5 text-muted-foreground tabular-nums">{workers.length}</span>}
          </>
        ),
        title: 'Sessions',
      }
    return { icon: CREW_ICON[panel], text: CREW_LABEL[panel], title: CREW_LABEL[panel] }
  }

  const panel = (key: CrewTabKey) => {
    if (key.startsWith('new:'))
      return (
        <NewTab
          prs={prs}
          artifacts={artifacts}
          previews={previews}
          panels={CREW_PANELS}
          panelLabel={(p) => CREW_LABEL[p]}
          panelIcon={(p) => CREW_ICON[p]}
          onOpen={(target) => tabs.replace(key, target)}
          onOpenPreview={(s) => {
            setPreview(s.url)
            tabs.replace(key, 'artifacts')
          }}
        />
      )
    if (key.startsWith('pr:')) {
      const url = key.slice(3)
      const worker = ownerOf(url)
      // A PR no session of the crew lists any more: its link, without a live read.
      if (!worker)
        return (
          <div className="min-h-0 flex-1 overflow-y-auto">
            <PullRequestPanel changes={[]} pr={{ url, number: prNumber(url) }} />
          </div>
        )
      return (
        <WorkerPr
          worker={worker}
          url={url}
          state={stateOf(url)}
          onAsk={(text) => {
            // The dork's own PR: its own composer.
            if (worker.id === dork.id) return onAsk?.(text)
            // The PR's next step ("Resolve conflicts", "Fix checks") is for the worker that owns it: its composer, opened in place.
            setDraft(worker.id, text)
            setOpen(worker.id)
            tabs.open('sessions')
          }}
        />
      )
    }
    if (key === 'artifacts') {
      const shown = previews.find((p) => p.url === preview)
      if (shown) return <PreviewBrowser server={shown} onBack={() => setPreview(undefined)} />
      return (
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
          <Artifacts artifacts={artifacts} changes={[]} previews={previews} onOpenChanges={() => {}} onOpenPreview={(s) => setPreview(s.url)} />
        </div>
      )
    }
    return open && workers.some((w) => w.id === open) ? (
      <WorkerPanel id={open} dork={dork} onClose={() => setOpen(undefined)} />
    ) : (
      <Sessions dorkId={dork.id} workers={workers} loading={all === undefined} onOpen={setOpen} onAsk={onAsk} />
    )
  }

  return (
    <aside aria-label="Dork details" data-details-panel className="flex h-full min-h-0 min-w-0 flex-col border-l border-border [--details-edge:10px] [--details-text:18px]">
      <Tabs value={tabs.selected} onValueChange={(v) => tabs.select(v as CrewTabKey)} className="min-h-0 min-w-0 flex-1 gap-0">
        {/* 48px, matching PageHeader and ChatDetails: labels sit on the chat title's 24px line and the bottom hairline meets the chat header's. */}
        <div data-tauri-drag-region className="flex h-12 min-w-0 shrink-0 items-center gap-0.5 border-b border-border px-(--details-edge)">
          <TabsList className="h-7! min-w-0 justify-start gap-0.5 overflow-x-auto rounded-none bg-transparent p-0 [scrollbar-width:none]">
            {tabs.keys.map((key) => {
              const { icon, text, title } = label(key)
              return (
                <OpenTab key={key} value={key} icon={icon} title={title} onClose={() => tabs.close(key)}>
                  {text}
                </OpenTab>
              )
            })}
            <Tip label="New tab">
              <Button variant="ghost" size="icon-sm" className={`shrink-0 ${BAR_BUTTON} size-7!`} aria-label="New tab" onClick={tabs.add}>
                <PlusIcon />
              </Button>
            </Tip>
          </TabsList>
          {onClose && (
            <Tip label="Hide dork details">
              <Button variant="ghost" size="icon-sm" className={`ml-auto shrink-0 ${BAR_BUTTON} size-7!`} aria-label="Hide dork details" onClick={onClose}>
                <PanelLeftIcon className="rotate-180" />
              </Button>
            </Tip>
          )}
        </div>
        {tabs.keys.map((key) => (
          <TabsContent key={key} value={key} className="flex min-h-0 flex-col">
            {panel(key)}
          </TabsContent>
        ))}
      </Tabs>
    </aside>
  )
}

type SessionGroup = 'needs' | 'progress' | 'review' | 'failed' | 'done'
const GROUPS: { id: SessionGroup; label: string }[] = [
  { id: 'needs', label: 'Needs you' },
  { id: 'progress', label: 'In progress' },
  { id: 'review', label: 'In review' },
  { id: 'failed', label: 'Failed' },
  { id: 'done', label: 'Done' },
]
const MOVING = new Set(['creating', 'working', 'waking'])

/**
 * Where a worker sits in Sessions: waiting on the owner (a secure input, their computer, a merge, a machine change, or the worker's own
 * `status_set` saying it needs them) first, then working, then holding an open pull request, failed, and done.
 */
export function sessionGroup(w: Pick<Worker, 'state' | 'needsAttention' | 'prUrl' | 'prState'>): SessionGroup {
  if (w.needsAttention) return 'needs'
  if (w.state === 'error') return 'failed'
  if (MOVING.has(w.state)) return 'progress'
  if (w.prUrl && w.prState !== 'merged' && w.prState !== 'closed') return 'review'
  return 'done'
}

const ATTENTION_LABEL: Partial<Record<NonNullable<Worker['attention']>['kind'], string>> = { input: 'Secure input', computer: 'Computer access' }

/** A row's second line: what the owner has to do, else what the worker says it is doing, else the start of its latest message. */
function detailOf(w: Worker): string {
  const a = w.attention
  if (a) return ATTENTION_LABEL[a.kind] ? `${ATTENTION_LABEL[a.kind]}: ${a.text}` : a.text
  return w.statusNote ?? w.preview ?? w.repo
}

/** Collapsed groups, per dork, for the page's life. */
const closedGroups = new Map<string, Set<SessionGroup>>()

/**
 * The dork's workers grouped by status (Needs you, In progress, In review, Failed, Done), each group a filled header that folds, its
 * sessions floating rows under it, newest activity first: state, title, PR and when, then what it needs or is doing.
 */
function Sessions({ dorkId, workers, loading, onOpen, onAsk }: { dorkId: string; workers: Worker[]; loading: boolean; onOpen: (id: string) => void; onAsk?: (text: string) => void }) {
  const [closed, setClosed] = useState<Set<SessionGroup>>(() => closedGroups.get(dorkId) ?? new Set())
  if (loading)
    return (
      <p role="status" className="px-(--details-text) text-sm text-muted-foreground">
        Loading sessions…
      </p>
    )
  if (!workers.length)
    return (
      <EmptyState figure="relay" title="No sessions yet" description="The sessions this dork starts for its goal show up here.">
        {onAsk && (
          <Button size="sm" variant="outline" onClick={() => onAsk('Plan the goal and start the sessions it needs.')}>
            Ask for a plan
          </Button>
        )}
      </EmptyState>
    )
  const toggle = (g: SessionGroup, open: boolean) => {
    const next = new Set(closed)
    if (open) next.delete(g)
    else next.add(g)
    closedGroups.set(dorkId, next)
    setClosed(next)
  }
  const sorted = [...workers].sort((a, b) => b.lastActivityAt - a.lastActivityAt)
  return (
    <div aria-label="Sessions" className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-2">
      {GROUPS.map(({ id, label }) => {
        const rows = sorted.filter((w) => sessionGroup(w) === id)
        if (!rows.length) return null
        const open = !closed.has(id)
        return (
          <Collapsible key={id} open={open} onOpenChange={(o) => toggle(id, o)} render={<section aria-label={label} data-group={id} className="flex flex-col gap-0.5" />}>
            <CollapsibleTrigger className="flex h-8 w-full cursor-pointer items-center gap-1.5 rounded-[6px] bg-foreground/[0.04] px-2.5 text-left text-sm outline-none hover:bg-foreground/[0.06] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring">
              <span>{label}</span>
              <span className="text-muted-foreground tabular-nums">{rows.length}</span>
              <ChevronDownIcon aria-hidden className={`size-3.5 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none ${open ? '' : '-rotate-90'}`} />
            </CollapsibleTrigger>
            <CollapsibleContent render={<ul className="flex flex-col gap-0.5" />}>
              {rows.map((w) => (
                <li key={w.id}>
                  <SessionRow worker={w} onOpen={() => onOpen(w.id)} />
                </li>
              ))}
            </CollapsibleContent>
          </Collapsible>
        )
      })}
    </div>
  )
}

function SessionRow({ worker: w, onOpen }: { worker: Worker; onOpen: () => void }) {
  const stateLabel = w.needsAttention ? 'Needs you' : (STATE_LABEL[w.state] ?? w.state)
  const detail = detailOf(w)
  return (
    <button
      type="button"
      onClick={onOpen}
      title={`${w.title}\n${w.repo}`}
      data-state={w.state}
      className="grid w-full min-w-0 grid-cols-[14px_minmax(0,1fr)_auto] items-start gap-x-2.5 gap-y-0.5 rounded-[6px] px-2.5 py-2 text-left outline-none hover:bg-foreground/[0.04] focus-visible:bg-foreground/[0.05]"
    >
      <DorkIcon size={14} state={dorkIconState(w.state, { attention: w.needsAttention, unread: w.unread })} label={stateLabel} className="mt-[3px]" />
      <span className="min-w-0 truncate text-sm">{w.title}</span>
      <span className="shrink-0 text-right text-xs text-muted-foreground tabular-nums">
        {w.prUrl ? (
          <span data-pr={w.prState} className={prStatus(w.prState).className}>
            #{prNumber(w.prUrl)}
          </span>
        ) : null}
      </span>
      <span className={`col-start-2 min-w-0 truncate text-xs ${w.attention ? 'text-foreground/80' : 'text-muted-foreground'}`}>{detail}</span>
      <span className="shrink-0 text-right text-xs text-muted-foreground tabular-nums">{ago(w.lastActivityAt)}</span>
    </button>
  )
}

/**
 * One worker open in place: a full-width bar (its state and title; open it full screen, stop its turn, archive it, close) and its chat
 * under it, which the owner can talk in like any other. Full screen is the worker's own page, with its own details and a crumb back here.
 */
function WorkerPanel({ id, dork, onClose }: { id: string; dork: DorkView; onClose: () => void }) {
  const worker = useDork(id)
  const { actions } = useDorksClient()
  const navigate = useNavigate()
  if (!worker)
    return (
      <p role="status" className="px-(--details-text) text-sm text-muted-foreground">
        {worker === null ? 'That session is gone.' : 'Loading session…'}
      </p>
    )
  const working = worker.state === 'working'
  const act = (what: string, f: () => Promise<unknown>) => () => void f().catch((e: unknown) => toast.error(e instanceof Error ? e.message : `Could not ${what}`))
  return (
    <section aria-label={`Session ${worker.title}`} className="flex min-h-0 flex-1 flex-col" data-state={worker.state}>
      <div className="flex h-10 min-w-0 shrink-0 items-center gap-0.5 border-b pr-(--details-edge) pl-(--details-text)">
        <DorkIcon
          size={14}
          state={dorkIconState(worker.state, { attention: worker.needsAttention })}
          label={worker.needsAttention ? 'Needs attention' : (STATE_LABEL[worker.state] ?? worker.state)}
          className="mr-2"
        />
        <span className="min-w-0 flex-1 truncate text-sm" title={worker.title}>
          {worker.title}
        </span>
        <BarAction label="Open full screen" onClick={() => void navigate({ to: '/dorks', search: { dork: worker.id } })}>
          <Maximize2Icon />
        </BarAction>
        {working && (
          <BarAction label="Stop" onClick={act('stop it', () => actions.interrupt(worker.id))}>
            <SquareIcon />
          </BarAction>
        )}
        {!worker.archived && (
          <BarAction
            label="Archive"
            onClick={act('archive it', async () => {
              await actions.archiveDork(worker.id, true)
              onClose()
            })}
          >
            <ArchiveIcon />
          </BarAction>
        )}
        <BarAction label={`Back to ${dork.title}'s sessions`} onClick={onClose}>
          <XIcon />
        </BarAction>
      </div>
      <SessionChat dork={worker} compact />
    </section>
  )
}

function BarAction({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <Tip label={label}>
      <Button variant="ghost" size="icon-sm" className={`shrink-0 ${BAR_BUTTON} size-7!`} aria-label={label} onClick={onClick}>
        {children}
      </Button>
    </Tip>
  )
}

/** Everything the crew produced: the dork's and each worker's screenshots and running previews, named by the session they came from. */
function crewArtifacts(dork: DorkView, workers: Worker[], imageUrl: (id: string, width?: number) => string): { artifacts: Artifact[]; previews: PreviewServer[] } {
  const sessions = [dork, ...workers]
  const artifacts: Artifact[] = sessions.flatMap((s) =>
    (s.images ?? []).map((i, n) => ({
      id: i.id,
      // Comments are the session's own: only the dork's screenshots take them here (a worker's do on its own page).
      ...(s.id === dork.id ? { imageId: i.id } : {}),
      name: `${s.title} · ${i.caption ?? `Screenshot ${n + 1}`}`,
      type: 'Screenshot',
      src: imageUrl(i.id),
      thumb: imageUrl(i.id, THUMB_WIDTH),
      width: i.width,
      height: i.height,
    })),
  )
  const previews: PreviewServer[] = sessions.flatMap((s) => (s.previews ?? []).map((p) => ({ name: `${s.title} · ${p.title ?? `Port ${p.port}`}`, url: p.url, port: p.port })))
  return { artifacts, previews }
}

/**
 * The crew's pull requests, one per PR (two workers can hold the same one, when one picked up another's): every PR each session lists
 * (its `prs`, else its headline), by repository and number, and the session that owns each (a live worker's over an archived one's).
 */
function crewPrs(crew: Worker[]): { prs: IndexPr[]; ownerOf: (url: string) => Worker | undefined } {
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

/** A crew session's pull request, read live from GitHub as in Chat details, with its merge and branch update. No local changes. Its asks ("Resolve conflicts") go to that session. */
function WorkerPr({ worker, url, state, onAsk }: { worker: Worker; url: string; state?: Worker['prState']; onAsk: (text: string) => void }) {
  const { actions } = useDorksClient()
  // Read by URL: a session can hold several PRs, and its headline moves to each one it opens.
  const pr = usePullRequest(worker.id, url)
  const refresh = useCallback(() => actions.refreshPullRequest(worker.id, url), [actions, worker.id, url])
  const data: PullRequestPanelData = {
    view: pr.data,
    error: pr.error?.message,
    refresh,
    merge: async (method, sha) => void (await actions.mergePullRequest(worker.id, method, sha, url)),
    updateBranch: (sha) => actions.updatePullRequestBranch(worker.id, sha, url),
    markReady: () => actions.markPullRequestReady(worker.id, url),
  }
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <PullRequestPanel changes={[]} pr={{ url, number: prNumber(url), state }} pullRequest={data} onAsk={onAsk} />
    </div>
  )
}
