import { useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useDorks } from '@dorks/client/react'
import { CircleUserIcon, IconSidebarHiddenRightWide, UsersIcon } from '@dorks/ui/icons'
import { Button } from '@dorks/ui/button'
import { PanelLoader } from '@dorks/ui/dork-loader'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@dorks/ui/tabs'
import { ago } from '../lib/time'
import { DorkFace } from './DorkFace'
import { dorkIconState } from './DorkIcon'
import { DorkProfile } from './DorkProfile'
import { EmptyState } from './EmptyState'
import { BAR_BUTTON } from './PreviewBrowser'
import { prStatus } from './PrStatus'
import { TAB_CLASS } from './PullRequestPanel'
import type { DorkView } from './SessionChat'
import { SESSION_GROUPS, SessionGroupSection, sessionGroup, type SessionGroup } from './SessionGroups'
import { ShimmerTitle } from './ShimmerTitle'
import { Tip } from './Tip'
import { PanelScroll } from './TopFade'

type Worker = NonNullable<ReturnType<typeof useDorks>>[number]
type CrewTab = 'workers' | 'details'

const prNumber = (url: string) => Number(/\/pull\/(\d+)/.exec(url)?.[1]) || undefined

const ATTENTION_LABEL: Partial<Record<NonNullable<Worker['attention']>['kind'], string>> = {
  input: 'Secure input',
  computer: 'Computer access',
}

/** A row's second line: what the owner has to do, else what the worker says it is doing, else the start of its latest message. */
function detailOf(w: Worker): string {
  const a = w.attention
  if (a) return ATTENTION_LABEL[a.kind] ? `${ATTENTION_LABEL[a.kind]}: ${a.text}` : a.text
  return w.statusNote ?? w.preview ?? w.repo
}

/** Collapsed status groups, per nerd, for the page's life. */
const closedGroups = new Map<string, Set<SessionGroup>>()

/**
 * A worker the nerd's thread asked to open (a crew line in its chat), by nerd. The desktop opens a worker as its own chat;
 * this queue is the phone's way in, which keeps its own crew view.
 */
const askedWorker = new Map<string, string>()

/** Asks to open a worker of a nerd (docs/crew.md). */
export function requestWorker(dorkId: string, workerId: string) {
  askedWorker.set(dorkId, workerId)
}

/**
 * A nerd's right panel (docs/crew.md): Workers (its active workers grouped by status, clicking one opens its full chat)
 * and Details (what it runs on, its routines, and its setup). Uses the same 48px tab bar and hairline as ChatDetails.
 */
export function CrewDetails({ dork, onClose, onAsk }: { dork: DorkView; onClose?: () => void; onAsk?: (text: string) => void }) {
  const all = useDorks(false)
  const workers = (all ?? []).filter((d) => d.parentId === dork.id)
  const navigate = useNavigate()
  const [tab, setTab] = useState<CrewTab>('workers')
  const openWorker = (id: string) => void navigate({ to: '/dorks', search: { dork: id } })
  return (
    <aside aria-label="Nerd details" data-details-panel data-dork-details className="relative flex h-full min-h-0 min-w-0 flex-col border-l border-border [--details-edge:10px] [--details-text:18px]">
      <Tabs value={tab} onValueChange={(v) => setTab(v as CrewTab)} className="min-h-0 min-w-0 flex-1 gap-0">
        {/* 48px, matching ChatDetails and PageHeader. */}
        <div data-tauri-drag-region="deep" className="relative z-20 flex h-12 min-w-0 shrink-0 items-center gap-0.5 px-(--details-edge)">
          <TabsList data-dork-tabs className="h-7! min-w-0 justify-start gap-0.5 overflow-x-auto rounded-none bg-transparent p-0 [scrollbar-width:none]">
            <TabsTrigger value="workers" className={TAB_CLASS}>
              <UsersIcon />
              <span>Workers</span>
              {workers.length > 0 && <span className="ml-0.5 text-muted-foreground tabular-nums">{workers.length}</span>}
            </TabsTrigger>
            <TabsTrigger value="details" className={TAB_CLASS}>
              <CircleUserIcon />
              <span>Details</span>
            </TabsTrigger>
          </TabsList>
          {onClose && (
            <Tip label="Hide nerd details">
              <Button variant="ghost" size="icon-sm" className={`ml-auto shrink-0 ${BAR_BUTTON} size-7!`} aria-label="Hide nerd details" onClick={onClose}>
                <IconSidebarHiddenRightWide className="size-[18px]" />
              </Button>
            </Tip>
          )}
        </div>
        <TabsContent value="workers" className="flex min-h-0 flex-col">
          <WorkersList dorkId={dork.id} workers={workers} loading={all === undefined} onOpen={openWorker} onAsk={onAsk} />
        </TabsContent>
        <TabsContent value="details" className="flex min-h-0 flex-col">
          <DorkProfile dork={dork} onAsk={onAsk} />
        </TabsContent>
      </Tabs>
    </aside>
  )
}

/**
 * The nerd's workers grouped by status (Needs you, In progress, In review, Failed, Done), each group a filled header that folds,
 * its workers as rows under it, newest activity first: face, title, PR and when, then what it needs or is doing.
 */
function WorkersList({ dorkId, workers, loading, onOpen, onAsk }: { dorkId: string; workers: Worker[]; loading: boolean; onOpen: (id: string) => void; onAsk?: (text: string) => void }) {
  const [closed, setClosed] = useState<Set<SessionGroup>>(() => closedGroups.get(dorkId) ?? new Set())
  if (loading) return <PanelLoader label="Loading workers" />
  if (!workers.length)
    return (
      <EmptyState face="asleep" title="No workers yet">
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
    <PanelScroll aria-label="Workers" className="flex flex-col gap-2 p-2.5 pt-[calc(var(--bar)+10px)]">
      {SESSION_GROUPS.map(({ id, label }) => {
        const rows = sorted.filter((w) => sessionGroup(w) === id)
        if (!rows.length) return null
        const open = !closed.has(id)
        return (
          <SessionGroupSection key={id} id={id} label={label} count={rows.length} open={open} onOpenChange={(o) => toggle(id, o)}>
            {rows.map((w) => (
              <li key={w.id}>
                <WorkerRow worker={w} onOpen={() => onOpen(w.id)} />
              </li>
            ))}
          </SessionGroupSection>
        )
      })}
    </PanelScroll>
  )
}

function WorkerRow({ worker: w, onOpen }: { worker: Worker; onOpen: () => void }) {
  const detail = detailOf(w)
  return (
    <button
      type="button"
      onClick={onOpen}
      title={w.repo ? `${w.title}\n${w.repo}` : w.title}
      data-state={w.state}
      className="grid w-full min-w-0 grid-cols-[24px_minmax(0,1fr)_auto] items-start gap-x-2.5 gap-y-0.5 rounded-[6px] px-2.5 py-2 text-left outline-none hover:bg-foreground/[0.04] focus-visible:bg-foreground/[0.05]"
    >
      {/* Centred on the whole two-line block (title and summary), not on its first line. */}
      <DorkFace seed={w.faceSeed ?? w.id} state={dorkIconState(w.state, { attention: w.needsAttention, unread: w.unread, resizing: !!w.resizing })} size={24} className="row-span-2 self-center" />
      <ShimmerTitle id={w.id} text={w.title} working={w.state === 'working'} className={`min-w-0 truncate text-sm ${w.unread ? 'font-medium' : ''}`} />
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
