import { useEffect, useRef, useState } from 'react'
import { Link, useLocation } from '@tanstack/react-router'
import { ArchiveIcon, PlusIcon } from 'lucide-react'
import type { Dork } from '@dorks/client'
import { useDorks, useGithubRepos } from '@dorks/client/react'
import { Button, buttonVariants } from '@dorks/ui/button'
import { ago } from '../lib/time'
import { isDork } from '../lib/screenKind'
import { DORK_ICON_LABEL, dorkIconState } from './DorkIcon'
import { DorkFace, WorkerFace } from './DorkFace'
import { EmptyState } from './EmptyState'
import { SettingsEmptyState } from './settings/kit/empty'
import { LOCATION_NAMES } from '@dorks/shared'
import { LOCATION_ICONS } from './LocationMenu'
import { PageHeader } from './PageHeader'
import { ownerOf } from './RepoAvatar'
import { SESSION_GROUPS, SessionGroupSection, sessionGroup, type SessionGroup } from './SessionGroups'
import { SessionOwnerFilter } from './SessionOwnerFilter'
import { ownersOf, useOwnerScope } from './ownerScope'
import { PanelLoader } from '@dorks/ui/dork-loader'
import { ShimmerTitle } from './ShimmerTitle'

const ARCHIVED = 'archived'
type Group = SessionGroup | typeof ARCHIVED
const GROUPS = [...SESSION_GROUPS, { id: ARCHIVED, label: 'Archived' }] as const

/** Workers only, archived ones too; an archived dork is listed under Archived as well, so it can be restored from here. */
function groupSessions(active: Dork[], archived: Dork[], scope: string) {
  // Each list refreshes independently. An archive or restore can briefly put a session in both.
  const sessions = [...new Map([...archived, ...active.filter((d) => !isDork(d))].map((dork) => [dork.id, dork])).values()].sort((a, b) => b.lastActivityAt - a.lastActivityAt)
  const groups = new Map<Group, Dork[]>()
  for (const dork of sessions) {
    if (scope && ownerOf(dork.repo) !== scope) continue
    const group = dork.archived ? ARCHIVED : sessionGroup(dork)
    const rows = groups.get(group) ?? []
    rows.push(dork)
    groups.set(group, rows)
  }
  return groups
}

export function SessionsPage() {
  const active = useDorks()
  const archived = useDorks(true)
  const github = useGithubRepos()
  const owners = ownersOf(
    // A worker with no repository (a coordinator, a local one) has no owner to filter by.
    [...(active ?? []), ...(archived ?? [])].flatMap((dork) => (dork.repo ? [dork.repo] : [])),
    github,
  )
  const [scope, setScope] = useOwnerScope(owners)
  const [closed, setClosed] = useState<Set<Group>>(() => new Set())
  const { hash, state } = useLocation()
  const ready = active !== undefined && archived !== undefined
  // Each worker's dork, for its row: the dork that started it, or none (one the owner started).
  const dorksById = new Map([...(archived ?? []), ...(active ?? [])].filter(isDork).map((d) => [d.id, d]))
  const groups = ready ? groupSessions(active, archived, scope) : undefined
  const archiveLink = hash === ARCHIVED
  const scroller = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!ready) return
    if (!archiveLink) {
      if (!state.sessionsVisit) return
      const frame = requestAnimationFrame(() => scroller.current?.scrollTo(0, 0))
      return () => cancelAnimationFrame(frame)
    }
    setClosed((previous) => {
      if (!previous.has(ARCHIVED)) return previous
      const open = new Set(previous)
      open.delete(ARCHIVED)
      return open
    })
    // Direct links can arrive before the list has loaded and mounted the archive section.
    const frame = requestAnimationFrame(() => document.getElementById(ARCHIVED)?.scrollIntoView({ block: 'start' }))
    return () => cancelAnimationFrame(frame)
  }, [ready, archiveLink, state.sessionsVisit])

  const toggle = (group: Group, open: boolean) => {
    setClosed((previous) => {
      const next = new Set(previous)
      if (open) next.delete(group)
      else next.add(group)
      return next
    })
  }

  return (
    <>
      <PageHeader
        title={null}
        actions={
          <>
            <SessionOwnerFilter owners={owners} scope={scope} setScope={setScope} />
            <NewWorkerButton />
          </>
        }
      />
      <div ref={scroller} data-scroll-restoration-id="sessions" className="@container flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-2.5">
        {groups === undefined ? (
          <PanelLoader label="Loading workers" />
        ) : groups.size === 0 && !archiveLink ? (
          <NoSessions scope={scope} clearScope={() => setScope('')} />
        ) : (
          GROUPS.map(({ id, label }) => {
            const rows = groups.get(id) ?? []
            if (rows.length === 0 && !(id === ARCHIVED && archiveLink)) return null
            return (
              <SessionGroupSection key={id} id={id} anchor={id === ARCHIVED ? ARCHIVED : undefined} label={label} count={rows.length} open={!closed.has(id)} onOpenChange={(open) => toggle(id, open)}>
                {rows.length === 0 ? (
                  <li>
                    <EmptyState face="asleep" title={scope ? `No archived workers from ${scope}` : 'No archived workers'} />
                  </li>
                ) : (
                  rows.map((dork) => <SessionRow key={dork.id} dork={dork} parent={dork.parentId ? dorksById.get(dork.parentId) : undefined} />)
                )}
              </SessionGroupSection>
            )
          })
        )}
      </div>
    </>
  )
}

function NoSessions({ scope, clearScope }: { scope: string; clearScope: () => void }) {
  return (
    <SettingsEmptyState face="asleep" title={scope ? `No workers from ${scope}` : 'No workers yet'}>
      {scope ? (
        <Button size="sm" variant="outline" onClick={clearScope}>
          Show all owners
        </Button>
      ) : null}
    </SettingsEmptyState>
  )
}

/** A row's face, the one the sidebar and the dork's details show: a dork on its ball, a worker (a dork's, or a coding session of its own) alone, without it. */
function RowFace({ dork, state }: { dork: Dork; state: ReturnType<typeof dorkIconState> }) {
  return !isDork(dork) ? <DorkFace seed={dork.faceSeed ?? dork.id} state={state} size={24} /> : <WorkerFace id={dork.faceSeed ?? dork.id} state={state} size={24} />
}

/** New coding worker (docs/modes.md, "Workers"): the full form, with a repository, build and model. Most workers a dork starts. */
function NewWorkerButton() {
  return (
    <Link to="/dorks" search={{ mode: 'code' }} state={(prev) => ({ ...prev, visit: Date.now() })} className={buttonVariants({ size: 'sm' })}>
      <PlusIcon />
      New coding worker
    </Link>
  )
}

function SessionRow({ dork, parent }: { dork: Dork; parent?: Dork }) {
  const state = dorkIconState(dork.state, { attention: dork.needsAttention, unread: dork.unread, resizing: !!dork.resizing })
  const location = dork.location ?? 'cloud'
  const Location = LOCATION_ICONS[location]
  const activity = new Date(dork.lastActivityAt)
  return (
    <li>
      <Link
        to="/dorks"
        search={{ dork: dork.id }}
        className="flex min-h-10 items-center gap-2.5 rounded-md px-2.5 py-2 text-sm outline-none hover:bg-foreground/[0.04] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <span className="inline-flex size-6 shrink-0 items-center justify-center" title={dork.archived ? 'Archived' : DORK_ICON_LABEL[state]}>
          {dork.archived ? <ArchiveIcon aria-label="Archived" role="img" className="size-3.5 text-muted-foreground" /> : <RowFace dork={dork} state={state} />}
        </span>
        <span className="grid min-w-0 flex-1 gap-x-4 gap-y-0.5 @lg:grid-cols-[minmax(0,1fr)_minmax(0,12rem)] @lg:items-center">
          <span className="flex min-w-0 flex-col gap-0.5">
            <ShimmerTitle id={dork.id} text={dork.title} working={dork.state === 'working'} className="truncate" title={dork.title} />
            {/* A failed worker says why in the list: nobody has to open it to learn its turn died. */}
            {dork.state === 'error' && dork.error && (
              <span data-testid="session-error" className="truncate text-xs text-red-700 dark:text-red-300" title={dork.error}>
                {dork.error}
              </span>
            )}
          </span>
          <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground" title={dork.repo || undefined}>
            <Location aria-hidden className="size-3.5 shrink-0" />
            <span className="sr-only">{LOCATION_NAMES[location]}</span>
            <span className="truncate">{isDork(dork) ? 'Orchestrator' : dork.repo || 'No repository'}</span>
            {parent && (
              <span className="flex min-w-0 shrink items-center gap-1" title={`Started by ${parent.title}`}>
                <span aria-hidden>·</span>
                <WorkerFace id={parent.faceSeed ?? parent.id} state="awake" size={14} />
                <span className="truncate">{parent.title}</span>
              </span>
            )}
          </span>
        </span>
        <time className="w-16 shrink-0 text-right text-xs text-muted-foreground tabular-nums" dateTime={activity.toISOString()} title={activity.toLocaleString()}>
          <span className="sr-only">Last activity: </span>
          {ago(dork.lastActivityAt)}
        </time>
      </Link>
    </li>
  )
}
