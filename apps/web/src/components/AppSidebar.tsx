import { Children, useEffect, useState, type ReactNode } from 'react'
import { Link, useLinkProps, useLocation, useNavigate } from '@tanstack/react-router'
import { BlocksIcon, BoxIcon, ChevronRightIcon, PlusIcon, UsersRoundIcon } from 'lucide-react'
import { primaryDork, type DorkState } from '@dorks/shared'
import type { Usage } from '@dorks/client'
import { useBuilds, useDorks, useDorksClient, useGithubRepos, useUsage } from '@dorks/client/react'
import { cn } from '@dorks/ui/cn'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@dorks/ui/collapsible'
import { Button } from '@dorks/ui/button'
import { useSidebar } from '@dorks/ui/sidebar'
import { toast } from 'sonner'
import { useArchiveDork } from '../lib/archive'
import { isDork } from '../lib/screenKind'
import { SidebarLayoutContext, useSidebarLayout, type SidebarLayout } from '../lib/sidebarSections'
import { scopeKey, scopeOf, shownScope, useSidebarScope, type SidebarScope } from '../lib/sidebarScope'
import { AccountMenu } from './AccountMenu'
import { PeopleMenuHost } from './ChatPeople'
import { ChatList, ChatPrefetch, type Chat, type ChatRoute } from './ChatList'
import { SectionDialogHost } from './DorkSections'
import { DorkBalls } from './DorkBalls'
import { openNewDork } from './NewDorkDialog'
import { OrgSwitcher, StaticOrgSwitcher } from './OrgSwitcher'
import { SIDEBAR_ICON_BUTTON, SIDEBAR_ROW, SIDEBAR_SECTION } from './sidebarChrome'
import { useCloudPlace, useIsTeamOrg } from './CloudPlace'
import { UpdatePrompt } from './UpdatePrompt'
import { shellConfig } from '../lib/desktop'
import { SidebarShell } from './SidebarShell'

/** A dork's last words as a messages list shows them: the last of the messages its reply split into (a line of `---` splits them). */
const lastMessage = (text?: string) =>
  text
    ?.split(/^\s*---\s*$|\s---\s/m)
    .map((p) => p.trim())
    .filter(Boolean)
    .at(-1) || undefined

/** Dork states in which something is moving. Everything else (idle, sleeping, error) is shown as still. */
const MOVING: ReadonlySet<DorkState> = new Set(['creating', 'working', 'waking'])

export function AppSidebar() {
  const dorks = useDorks(false)
  const github = useGithubRepos()
  const limits = useUsage()
  const archive = useArchiveDork()
  const client = useDorksClient()
  const place = useCloudPlace()
  const team = useIsTeamOrg()
  const builds = useBuilds()
  // The primary (marked by the server, else the oldest dork) leads the balls.
  const primary = primaryDork(dorks)?.id
  // Agents' machine changes waiting for the owner: a count beside Builds, so a proposal is found from anywhere.
  const reviews = (builds ?? []).reduce((n, b) => n + b.drafts.filter((d) => d.status === 'submitted').length, 0)
  // Newest first by creation, never by activity: rows stay where they are until the owner drags them (ChatList remembers that order).
  const chats: Chat[] = (dorks ?? [])
    .toSorted((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id))
    .map((d) => ({
      id: d.id,
      title: d.title,
      preview: d.statusNote || lastMessage(d.preview),
      at: d.lastActivityAt,
      repo: d.repo,
      buildId: d.buildId,
      location: d.location,
      working: MOVING.has(d.state),
      state: d.state,
      attention: d.needsAttention,
      unread: d.unread,
      icon: isDork(d) ? d.icon : undefined,
      faceSeed: d.faceSeed,
      mode: d.mode,
      parentId: d.parentId,
      ...(d.id === primary ? { primary: true } : {}),
      createdBy: d.createdBy,
      people: d.people,
    }))
  return (
    <ChatPrefetch.Provider value={client.prefetchDork.bind(client)}>
      <AppSidebarView
        chats={chats}
        chatsLoaded={dorks !== undefined}
        counts={{ builds: reviews }}
        login={github?.login}
        sectionsKey={`dorks.sidebar-sections.${place?.org?.id ?? 'home'}`}
        scopeKey={scopeKey(place?.org?.id)}
        // In a team, the org's server answers with the GitHub accounts its Dorks GitHub App is installed on: the first stands in for a missing logo.
        switcher={<OrgSwitcher login={github?.login} owner={team ? github?.orgs[0] : null} />}
        limits={limits}
        version={shellConfig()?.version}
        usage={<UpdatePrompt />}
        onArchive={(id) => void archive(id).catch((e: unknown) => toast.error(e instanceof Error ? e.message : 'Could not archive the chat'))}
      />
      <PeopleMenuHost />
    </ChatPrefetch.Provider>
  )
}

const COLLAPSED_KEY = 'dorks.collapsed-repos'

/** The groups folded shut, remembered per browser. */
function useCollapsed() {
  const [collapsed, setCollapsed] = useState<Set<string>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? '[]') as string[])
    } catch {
      return new Set()
    }
  })
  useEffect(() => {
    try {
      localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...collapsed]))
    } catch {
      // Not remembered.
    }
  }, [collapsed])
  const toggle = (id: string, open: boolean) =>
    setCollapsed((prev) => {
      const next = new Set(prev)
      if (open) next.delete(id)
      else next.add(id)
      return next
    })
  return [collapsed, toggle] as const
}

/**
 * The title bar's +, after back and forward: New dork, a dialog that asks its name and starts it (NewDorkDialog). The balls' dashed
 * ball does the same; New session, in No dork, starts a worker of the owner's own.
 */
function NewDorkButton() {
  const { isMobile, setOpenMobile } = useSidebar()
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      onClick={() => {
        if (isMobile) setOpenMobile(false)
        openNewDork()
      }}
      className={SIDEBAR_ICON_BUTTON}
      aria-label="New dork"
      title="New dork"
    >
      <PlusIcon />
    </Button>
  )
}

/**
 * The dorks in the balls' order: the primary and the pinned dorks, then each of the owner's sections (lib/sidebarSections.ts), then
 * the rest, newest first. A group the owner has none in is left out.
 */
function ballGroups(dorks: Chat[], layout: SidebarLayout): Chat[][] {
  const pinned = new Set(layout.pinned)
  const primary = dorks.filter((c) => c.primary)
  const pins = layout.pinned.map((id) => dorks.find((c) => c.id === id && !c.primary)).filter((c): c is Chat => !!c)
  const placed = (c: Chat) => !c.primary && !pinned.has(c.id) && layout.placed[c.id]
  const sections = layout.sections.map((s) => dorks.filter((c) => placed(c) === s.id))
  const rest = dorks.filter((c) => !c.primary && !pinned.has(c.id) && !placed(c))
  return [[...primary, ...pins], ...sections, rest]
}

/**
 * The app's sidebar, an ADE's (docs/modes.md, "App"): a 48px title bar (the traffic lights, back and forward, New dork), then the
 * **dork balls**, the row of coordinators that picks what the sidebar lists: No dork (the workers the owner started directly) or one
 * dork (its thread and the workers it started). Under them the app's pages (Workers, Builds with the machine changes to review,
 * Plugins), then the picked scope: No dork's New session, or the dork's own thread row, then the scope's workers, each a chat row that
 * opens full width. The foot holds where you work (the org switcher), Settings and the version. It sits in a resizable panel (see
 * AppFrame); on phones it is shadcn's sheet.
 *
 * Opening a chat moves the balls to its scope, so the sidebar always lists what is open; picking a ball opens its place (the dork's
 * thread, or the new worker form for No dork).
 *
 * `usage` is the slot above the foot: the live update prompt in the app, static data (or nothing) in demos.
 */
export function AppSidebarView({
  chats,
  chatsLoaded = true,
  counts,
  login,
  orderKey = 'dorks.chat-order',
  sectionsKey = `${orderKey}.sections`,
  scopeKey: scopeStorageKey = `${orderKey}.scope`,
  chatTo = '/dorks' as ChatRoute,
  usage,
  limits,
  version,
  onArchive,
  switcher,
}: {
  chats: Chat[]
  chatsLoaded?: boolean
  /** A count beside a page (Builds: machine changes to review); nothing when zero. */
  counts?: { builds?: number }
  /** The GitHub CLI's login, for the personal org's picture when there is no switcher. */
  login?: string | null
  orderKey?: string
  /** Where the sections and pins are kept: per org in the app. */
  sectionsKey?: string
  /** Where the picked ball is kept: per org in the app (lib/sidebarScope.ts). */
  scopeKey?: string
  chatTo?: ChatRoute
  usage?: ReactNode
  /** The agents' and Boat's usage, for the version menu's Usage. */
  limits?: Usage
  /** The running app's version (the desktop shell's), shown at the foot. */
  version?: string
  /** Archives a chat from its row (hover button, right-click menu). */
  onArchive?: (id: string) => void
  /** The org switcher (OrgSwitcher); a static Personal row without one (demos). */
  switcher?: ReactNode
}) {
  const { search } = useLocation()
  const navigate = useNavigate()
  const dork = (search as { dork?: unknown }).dork
  const selected = typeof dork === 'string' ? dork : undefined
  const layout = useSidebarLayout(sectionsKey)
  const [stored, setScope] = useSidebarScope(scopeStorageKey)
  const dorks = chats.filter(isDork)
  const scope = shownScope(
    stored,
    dorks.map((c) => c.id),
    dorks.find((c) => c.primary)?.id,
  )
  // The open chat's scope wins: opening a worker from anywhere (search, a card, a link) shows it among its scope's rows. The new
  // worker form starts a worker of the owner's own, so it is No dork's.
  const open = chats.find((c) => c.id === selected)
  const newWorker = !selected && (search as { mode?: unknown }).mode === 'code'
  const openScope = open ? scopeOf(open) : newWorker ? 'none' : undefined
  useEffect(() => {
    if (openScope && openScope !== stored) setScope(openScope)
  }, [openScope, stored, setScope])
  const shown = openScope ?? scope
  const scoped = chats.filter((c) => !isDork(c) && scopeOf(c) === shown)
  const needsYou = new Set(chats.filter((c) => c.attention).map(scopeOf))
  const workersNeedYou = chats.filter((c) => !isDork(c) && c.attention).length
  const pick = (next: SidebarScope) => {
    setScope(next)
    // A ball opens its place: the dork's thread, or for No dork the new worker form. Demos (another chat route) only filter.
    if (chatTo !== '/dorks') return
    void navigate({ to: '/dorks', search: next === 'none' ? { mode: 'code' } : { dork: next }, state: (prev) => ({ ...prev, visit: Date.now() }) })
  }
  const head = dorks.find((c) => c.id === shown)
  const listProps = { orderKey, to: chatTo, activeId: selected, onArchive }
  return (
    <SidebarLayoutContext.Provider value={layout}>
      <SidebarShell
        rowRadius={12}
        actions={<NewDorkButton />}
        footer={
          <>
            {usage}
            <AccountMenu version={version} usage={limits} leading={switcher ?? <StaticOrgSwitcher login={login} />} />
          </>
        }
      >
        <DorkBalls groups={ballGroups(dorks, layout.layout)} scope={shown} onPick={pick} needsYou={needsYou} />
        <Pages workersNeedYou={workersNeedYou} reviews={counts?.builds ?? 0} />
        <div className="flex shrink-0 flex-col gap-0.5">
          {head ? (
            <nav aria-label={`${head.title}'s thread`} data-group="dork" className="flex shrink-0 flex-col gap-0.5">
              <ChatList {...listProps} chats={[head]} orderKey={`${orderKey}.dork`} />
            </nav>
          ) : (
            <NewSessionRow active={newWorker} />
          )}
        </div>
        <ScopeWorkers key={shown} label={head ? 'Workers' : 'Your workers'} workers={scoped} loaded={chatsLoaded} listProps={listProps} scope={shown} />
      </SidebarShell>
      <SectionDialogHost api={layout} />
    </SidebarLayoutContext.Provider>
  )
}

/** New session, No dork's first row: the full form for a worker of the owner's own (repository, build, model). */
function NewSessionRow({ active, secondary }: { active?: boolean; secondary?: boolean }) {
  const { isMobile, setOpenMobile } = useSidebar()
  const link = useLinkProps({
    to: '/dorks',
    search: { mode: 'code' },
    onClick: () => {
      if (isMobile) setOpenMobile(false)
    },
    // A fresh state on every click lets the same page visit focus the composer again.
    state: (prev) => ({ ...prev, visit: Date.now() }),
  })
  return (
    <a {...link} className={cn(SIDEBAR_ROW, 'h-9 gap-2.5 rounded-[10px] px-2', secondary && 'text-muted-foreground/60')} aria-current={active ? 'page' : undefined}>
      <PlusIcon aria-hidden className="size-4! text-muted-foreground" />
      New session
    </a>
  )
}

/** The app's pages, under the balls: every worker, the builds (with the machine changes to review) and the plugins. */
function Pages({ workersNeedYou, reviews }: { workersNeedYou: number; reviews: number }) {
  const { isMobile, setOpenMobile } = useSidebar()
  const { pathname } = useLocation()
  const close = () => isMobile && setOpenMobile(false)
  const row = (to: string) => ({ 'aria-current': pathname === to ? ('page' as const) : undefined, onClick: close, className: `${SIDEBAR_ROW} h-9 gap-2.5 rounded-[10px] px-2` })
  const icon = 'size-4! shrink-0 text-muted-foreground'
  return (
    <nav aria-label="Pages" className="-my-1 flex shrink-0 flex-col gap-0.5">
      <Link to="/sessions" state={(prev) => ({ ...prev, visit: Date.now(), sessionsVisit: Date.now() })} {...row('/sessions')}>
        <UsersRoundIcon aria-hidden className={icon} />
        <span className="flex-1 truncate">Workers</span>
        <Count n={workersNeedYou} label="need you" />
      </Link>
      <Link to="/settings/builds" {...row('/settings/builds')}>
        <BoxIcon aria-hidden className={icon} />
        <span className="flex-1 truncate">Builds</span>
        <Count n={reviews} label="to review" />
      </Link>
      <Link to="/settings/plugins" {...row('/settings/plugins')}>
        <BlocksIcon aria-hidden className={icon} />
        <span className="flex-1 truncate">Plugins</span>
      </Link>
    </nav>
  )
}

function Count({ n, label }: { n: number; label: string }) {
  if (n <= 0) return null
  return (
    <span className="rounded-full bg-foreground px-1.5 text-xs leading-5 font-medium text-background tabular-nums" aria-label={`${n} ${label}`}>
      {n}
    </span>
  )
}

/** The picked scope's workers: chat rows that open full width, newest first unless dragged. */
function ScopeWorkers({
  label,
  workers,
  loaded,
  scope,
  listProps,
}: {
  label: string
  workers: Chat[]
  loaded: boolean
  scope: SidebarScope
  listProps: Omit<React.ComponentProps<typeof ChatList>, 'chats'>
}) {
  const [collapsed, toggle] = useCollapsed()
  const id = `scope:${scope}`
  if (loaded && workers.length === 0) return scope === 'none' ? null : <p className="px-2 text-xs leading-5 text-muted-foreground">Workers this dork starts show here.</p>
  return (
    <Group id={id} label={label} open={!collapsed.has(id)} onOpenChange={(open) => toggle(id, open)}>
      <ChatList {...listProps} chats={workers} orderKey={`${listProps.orderKey}.${id}`} />
    </Group>
  )
}

/** A section of rows under a label that folds it shut (remembered). */
function Group({ id, label, open, onOpenChange, children }: { id: string; label: string; open: boolean; onOpenChange: (open: boolean) => void; children: ReactNode }) {
  const hasContent = Children.count(children) > 0
  return (
    <Collapsible data-group={id} open={open} onOpenChange={onOpenChange} render={<nav aria-label={label} className="flex shrink-0 flex-col gap-0.5" />}>
      <div className={cn(SIDEBAR_SECTION, 'group/section pr-0.5 pl-0')}>
        {hasContent ? (
          <CollapsibleTrigger className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-1 rounded-[6px] pl-2 text-left outline-none hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring">
            <span className="min-w-0 truncate">{label}</span>
            <ChevronRightIcon aria-hidden className={`size-3 shrink-0 transition-transform duration-150 motion-reduce:transition-none ${open ? 'rotate-90' : ''}`} />
          </CollapsibleTrigger>
        ) : (
          <span className="flex-1 pl-2">{label}</span>
        )}
      </div>
      <CollapsibleContent className="flex flex-col gap-0.5">{children}</CollapsibleContent>
    </Collapsible>
  )
}
