import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useDork, useDorks, useDorksClient, usePullRequest } from '@dorks/client/react'
import { ArchiveIcon, ArrowLeftIcon, CircleUserIcon, FileTextIcon, LayersIcon, Maximize2Icon, PanelLeftIcon, PlusIcon, SearchIcon, SquareIcon, UsersIcon } from 'lucide-react'
import { Button } from '@dorks/ui/button'
import { Tabs, TabsContent, TabsList } from '@dorks/ui/tabs'
import { toast } from 'sonner'
import { Artifacts } from './chat-details/Artifacts'
import { ArtifactView } from './ArtifactCard'
import { NewTab } from './chat-details/NewTab'
import type { IndexPr } from './chat-details/prStack'
import type { Artifact } from './chat-details/types'
import { useOpenTabs, type TabsConfig } from './chat-details/useOpenTabs'
import { EmptyState } from './EmptyState'
import { dorkIconState } from './DorkIcon'
import { WorkerFace } from './DorkFace'
import { BAR_BUTTON, PreviewBrowser, type PreviewServer } from './PreviewBrowser'
import { PrIcon, prStatus } from './PrStatus'
import { PullRequestPanel, type PullRequestPanelData } from './PullRequestPanel'
import { OpenTab } from './ChatDetails'
import { PAGE_CARD } from './chat-details/layout'
import { SessionChat, type DorkView } from './SessionChat'
import { DorkProfile } from './DorkProfile'
import { Tip } from './Tip'
import { setDraft } from '../lib/draft'
import { THUMB_WIDTH } from '../lib/images'
import { ago } from '../lib/time'
import { SESSION_GROUPS, SessionGroupSection, sessionGroup, type SessionGroup } from './SessionGroups'

type Worker = NonNullable<ReturnType<typeof useDorks>>[number]
type CrewPanel = 'details' | 'sessions' | 'artifacts'
/** An open tab: a panel, a worker's session (its own chat), a worker's pull request (by url), one of the dork's artifacts or a New tab, as in Chat details. */
type CrewTabKey = CrewPanel | `pr:${string}` | `new:${string}` | `session:${string}` | `artifact:${string}`

/** The Workers tab: the list a worker's own bar goes back to. */
export const WORKERS_TAB: CrewPanel = 'sessions'
const CREW_PANELS: CrewPanel[] = ['details', 'sessions', 'artifacts']
const CREW_LABEL: Record<CrewPanel, string> = { details: 'Details', sessions: 'Workers', artifacts: 'Artifacts' }
const CREW_ICON: Record<CrewPanel, ReactNode> = { details: <CircleUserIcon />, sessions: <UsersIcon />, artifacts: <LayersIcon /> }
/** A dork opens its details on Details (DorkProfile) and Artifacts; each session it opens gets a tab; each worker's PR gets its tab as it opens. Remembered per dork. */
const CREW_TABS: TabsConfig<CrewTabKey> = {
  storageKey: 'dorks.dork-details-tabs.',
  panels: CREW_PANELS,
  initial: () => ({ keys: ['details', 'artifacts'], selected: 'details' }),
}

const STATE_LABEL: Record<string, string> = { creating: 'Starting', working: 'Working', waking: 'Waking', idle: 'Done', sleeping: 'Asleep', error: 'Failed' }
const prNumber = (url: string) => Number(/\/pull\/(\d+)/.exec(url)?.[1]) || undefined
const repoOf = (url: string) => /github\.com\/([^/]+\/[^/]+)\/pull\//.exec(url)?.[1]

/**
 * A worker the dork's thread asked to open (a crew line in its chat), by dork, until its details take it: they may not be on screen
 * yet when it is asked. `requestWorker` is the way in.
 */
const askedWorker = new Map<string, CrewTabKey>()
const workerRequests = new Set<() => void>()

/** Opens a worker of a dork in the dork's details as its own tab (docs/crew.md): now if they are showing, else when they next open. */
export function requestWorker(dorkId: string, workerId: string) {
  askedWorker.set(dorkId, `session:${workerId}`)
  for (const notify of workerRequests) notify()
}

/** Opens one of a dork's artifacts (a document its brain wrote, its card in the thread) in the dork's details, as requestWorker does. */
export function requestArtifact(dorkId: string, artifactId: string) {
  askedWorker.set(dorkId, `artifact:${artifactId}`)
  for (const notify of workerRequests) notify()
}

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
  // A worker opens as a full chat in the main area, as its sidebar row does (docs/modes.md, "App"); its old tabs still open here.
  const navigate = useNavigate()
  const setOpen = (id: string | undefined) => id && void navigate({ to: '/dorks', search: { dork: id } })
  const { open: openTab } = tabs
  useEffect(() => {
    const take = () => {
      const key = askedWorker.get(dork.id)
      if (!key) return
      askedWorker.delete(dork.id)
      openTab(key)
    }
    take()
    workerRequests.add(take)
    return () => void workerRequests.delete(take)
  }, [dork.id, openTab])
  const [preview, setPreview] = useState<string>()
  const { artifacts, previews } = crewArtifacts(dork, workers, actions.imageUrl, (id) => openTab(`artifact:${id}`))

  const label = (key: CrewTabKey): { icon: ReactNode; text: ReactNode; title: string } => {
    if (key.startsWith('new:')) return { icon: <SearchIcon />, text: 'New tab', title: 'New tab' }
    if (key.startsWith('session:')) {
      const worker = crew.find((w) => w.id === key.slice(8))
      const title = worker?.title ?? 'Worker'
      return {
        // The tab's own 6px gap and 2px more: 8px from the face's box (it fills it) to the title, as in the worker's bar.
        icon: <WorkerFace size={16} id={key.slice(8)} state={dorkIconState(worker?.state, { attention: worker?.needsAttention })} className="mr-0.5" />,
        text: <span className="max-w-32 truncate">{title}</span>,
        title,
      }
    }
    if (key.startsWith('artifact:')) {
      const title = dork.artifacts?.find((a) => a.id === key.slice(9))?.title ?? 'Document'
      return { icon: <FileTextIcon />, text: <span className="max-w-32 truncate">{title}</span>, title }
    }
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
            Workers
            {workers.length > 0 && <span className="ml-1.5 text-muted-foreground tabular-nums">{workers.length}</span>}
          </>
        ),
        title: 'Workers',
      }
    return { icon: CREW_ICON[panel], text: CREW_LABEL[panel], title: CREW_LABEL[panel] }
  }

  const panel = (key: CrewTabKey) => {
    // The bar's own X goes back to the Workers list (its tab stays open); only the tab's own X closes the tab.
    if (key.startsWith('session:')) return <WorkerPanel id={key.slice(8)} onBack={() => openTab(WORKERS_TAB)} onClose={() => tabs.close(key)} />
    if (key.startsWith('artifact:'))
      return (
        <div className="min-h-0 flex-1 overflow-y-auto px-(--details-text) py-5">
          <ArtifactView dorkId={dork.id} artifactId={key.slice(9)} />
        </div>
      )
    if (key === 'details') return <DorkProfile dork={dork} sessions={workers} onOpenSession={setOpen} onAsk={onAsk} />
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
          }}
        />
      )
    }
    if (key === 'artifacts') {
      const shown = previews.find((p) => p.url === preview)
      if (shown) return <PreviewBrowser server={shown} onBack={() => setPreview(undefined)} />
      return <Artifacts artifacts={artifacts} changes={[]} previews={previews} onOpenChanges={() => {}} onOpenPreview={(s) => setPreview(s.url)} />
    }
    return <Sessions dorkId={dork.id} workers={workers} loading={all === undefined} onOpen={setOpen} onAsk={onAsk} />
  }

  return (
    <aside aria-label="Dork details" data-details-panel data-dork-details className={`ml-1.5 flex h-full min-w-0 flex-col [--details-edge:10px] [--details-text:18px] ${PAGE_CARD}`}>
      <Tabs value={tabs.selected} onValueChange={(v) => tabs.select(v as CrewTabKey)} className="min-h-0 min-w-0 flex-1 gap-0">
        {/* The tabs are the panel's top row, 48px like the chat's top edge, with the panel's hide button at its right end. */}
        <div data-tauri-drag-region="deep" className="flex h-12 min-w-0 shrink-0 items-center gap-1 px-(--details-edge)">
          <TabsList data-dork-tabs className="h-7! min-w-0 justify-start gap-0.5 overflow-x-auto rounded-none bg-transparent p-0 [scrollbar-width:none]">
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
          // Every tab sits on the panel's grey; what is inside it (the Details cards, a chat's messages and composer) is white.
          <TabsContent key={key} value={key} className="flex min-h-0 flex-col">
            {panel(key)}
          </TabsContent>
        ))}
      </Tabs>
    </aside>
  )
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
        Loading workers…
      </p>
    )
  if (!workers.length)
    return (
      <EmptyState figure="hub" title="No workers yet">
        {onAsk && (
          <Button size="sm" variant="outline" onClick={() => onAsk('Plan the goal and start the workers it needs.')}>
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
    <div aria-label="Workers" className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-2">
      {SESSION_GROUPS.map(({ id, label }) => {
        const rows = sorted.filter((w) => sessionGroup(w) === id)
        if (!rows.length) return null
        const open = !closed.has(id)
        return (
          <SessionGroupSection key={id} id={id} label={label} count={rows.length} open={open} onOpenChange={(o) => toggle(id, o)}>
            {rows.map((w) => (
              <li key={w.id}>
                <SessionRow worker={w} onOpen={() => onOpen(w.id)} />
              </li>
            ))}
          </SessionGroupSection>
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
      className="grid w-full min-w-0 grid-cols-[24px_minmax(0,1fr)_auto] items-start gap-x-2.5 gap-y-0.5 rounded-[6px] px-2.5 py-2 text-left outline-none hover:bg-foreground/[0.04] focus-visible:bg-foreground/[0.05]"
    >
      {/* Centred on the whole two-line block (title and summary), not on its first line. */}
      <WorkerFace size={24} id={w.id} state={dorkIconState(w.state, { attention: w.needsAttention, unread: w.unread })} label={stateLabel} className="row-span-2 self-center" />
      <span className={`min-w-0 truncate text-sm ${w.unread ? 'font-medium' : ''} ${w.state === 'working' ? 'status-shimmer title-shimmer' : ''}`}>{w.title}</span>
      <span className="flex shrink-0 items-center justify-end gap-1.5 text-xs text-muted-foreground tabular-nums">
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
 * One worker in its own tab: a full-width bar (its face and title; open it full screen, stop its turn, archive it, back to the list)
 * and its chat under it, which the owner can talk in like any other. Full screen is the worker's own page, with its own details and a
 * crumb back here. The bar's last button goes back to Workers (`onBack`) and leaves the tab open: only the tab's own X closes it.
 */
function WorkerPanel({ id, onBack, onClose }: { id: string; onBack: () => void; onClose: () => void }) {
  const worker = useDork(id)
  const { actions } = useDorksClient()
  const navigate = useNavigate()
  if (!worker)
    return (
      <p role="status" className="px-(--details-text) text-sm text-muted-foreground">
        {worker === null ? 'That worker is gone.' : 'Loading worker…'}
      </p>
    )
  const act = (what: string, f: () => Promise<unknown>) => () => void f().catch((e: unknown) => toast.error(e instanceof Error ? e.message : `Could not ${what}`))
  return (
    <section aria-label={`Worker ${worker.title}`} className="flex min-h-0 flex-1 flex-col" data-state={worker.state}>
      <WorkerBar
        worker={worker}
        onBack={onBack}
        onOpenFull={() => void navigate({ to: '/dorks', search: { dork: worker.id } })}
        onStop={act('stop it', () => actions.interrupt(worker.id))}
        onArchive={act('archive it', async () => {
          await actions.archiveDork(worker.id, true)
          // An archived worker has nothing left to go back from: its tab goes.
          onClose()
        })}
      />
      <SessionChat dork={worker} compact />
    </section>
  )
}

/** A worker's bar: its face (its own box, 8px from the title), the title, then open full screen, stop (while it works), archive and back to Workers. */
export function WorkerBar({
  worker,
  onBack,
  onOpenFull,
  onStop,
  onArchive,
}: {
  worker: Pick<Worker, 'id' | 'title' | 'state' | 'needsAttention' | 'archived'>
  onBack: () => void
  onOpenFull: () => void
  onStop: () => void
  onArchive: () => void
}) {
  return (
    <div className="flex h-10 min-w-0 shrink-0 items-center gap-0.5 border-b pr-(--details-edge) pl-(--details-text)">
      <span className="mr-1.5 flex min-w-0 flex-1 items-center gap-2">
        <WorkerFace
          size={24}
          id={worker.id}
          state={dorkIconState(worker.state, { attention: worker.needsAttention })}
          label={worker.needsAttention ? 'Needs attention' : (STATE_LABEL[worker.state] ?? worker.state)}
        />
        <span className="min-w-0 flex-1 truncate text-sm" title={worker.title}>
          {worker.title}
        </span>
      </span>
      <BarAction label="Open full screen" onClick={onOpenFull}>
        <Maximize2Icon />
      </BarAction>
      {worker.state === 'working' && (
        <BarAction label="Stop" onClick={onStop}>
          <SquareIcon />
        </BarAction>
      )}
      {!worker.archived && (
        <BarAction label="Archive" onClick={onArchive}>
          <ArchiveIcon />
        </BarAction>
      )}
      <BarAction label="Back to workers" onClick={onBack}>
        <ArrowLeftIcon />
      </BarAction>
    </div>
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
function crewArtifacts(dork: DorkView, workers: Worker[], imageUrl: (id: string, width?: number) => string, openArtifact: (id: string) => void): { artifacts: Artifact[]; previews: PreviewServer[] } {
  const sessions = [dork, ...workers]
  // The documents and tables the dork's brain wrote come first: they are its own work, not a worker's.
  const docs: Artifact[] = (dork.artifacts ?? []).map((a) => ({ id: a.id, name: a.title, type: a.kind === 'table' ? 'Table' : 'Document', onOpen: () => openArtifact(a.id) }))
  const shots: Artifact[] = sessions.flatMap((s) =>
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
  return { artifacts: [...docs, ...shots], previews }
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
    markReady: () => actions.markPullRequestReady(worker.id, url),
  }
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <PullRequestPanel changes={[]} pr={{ url, number: prNumber(url), state }} pullRequest={data} onAsk={onAsk} />
    </div>
  )
}
