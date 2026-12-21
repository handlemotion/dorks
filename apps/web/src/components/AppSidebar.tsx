import { Children, useEffect, useRef, useState, type ReactNode } from 'react'
import { Link, useLinkProps, useLocation, useNavigate } from '@tanstack/react-router'
import { BlocksIcon, BoxIcon, ChevronRightIcon, PlusIcon } from 'lucide-react'
import { type DorkLocation, type DorkState } from '@dorks/shared'
import type { BuildView, Usage } from '@dorks/client'
import { useBuilds, useDorks, useDorksClient, useGithubRepos, useUsage } from '@dorks/client/react'
import { cn } from '@dorks/ui/cn'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@dorks/ui/collapsible'
import { Button } from '@dorks/ui/button'
import { useSidebar } from '@dorks/ui/sidebar'
import { toast } from 'sonner'
import { useArchiveDork } from '../lib/archive'
import { isDork } from '../lib/screenKind'
import { lastOpenKey, parseLastOpen, restoreSearch, type LastOpen } from '../lib/lastOpen'
import { useStoredValue } from '../lib/storedOrder'
import { CountBadge } from './CountBadge'
import { lastUsedBuild, sessionBuilds } from '../lib/lastEnvironment'
import { AccountMenu } from './AccountMenu'
import { PeopleMenuHost } from './ChatPeople'
import { ChatList, ChatPrefetch, type Chat, type ChatPr, type ChatRoute, type PrState } from './ChatList'
import { OrgSwitcher, StaticOrgSwitcher } from './OrgSwitcher'
import { SIDEBAR_ICON_BUTTON, SIDEBAR_ROW, SIDEBAR_SECTION } from './sidebarChrome'
import { useCloudPlace, useIsTeamOrg } from './CloudPlace'
import { HERE, LOCATION_ICONS } from './LocationMenu'
import { UpdatePrompt } from './UpdatePrompt'
import { shellConfig } from '../lib/desktop'
import { SidebarShell } from './SidebarShell'
import { openContextMenu } from '../lib/contextMenu'
import { openNewDork } from './NewDorkDialog'

const PR_NUMBER = /\/pull\/(\d+)/

/** The name of an `owner/name` repository. */
const nameOf = (repo: string) => repo.slice(repo.indexOf('/') + 1)

/** The session's pull requests; from an older server, which only names its latest, that one alone. */
function prsOf(d: { prs?: ChatPr[]; prUrl?: string; prState?: PrState }): ChatPr[] {
  if (d.prs?.length) return d.prs
  const n = d.prUrl && PR_NUMBER.exec(d.prUrl)?.[1]
  return n ? [{ number: Number(n), url: d.prUrl, state: d.prState }] : []
}

/** Dork states in which something is moving. Everything else (idle, sleeping, error) is shown as still. */
const MOVING: ReadonlySet<DorkState> = new Set(['creating', 'working', 'waking'])

/**
 * Splits active chats into:
 * - `orchestrators`: top-level orchestrators (`mode: 'nerd'`, no `parentId`),
 * - `workersByOrchestrator`: active workers spawned under a live orchestrator (shown nested directly under it),
 * - `sessions`: standalone active workers (shown in their build and repository groups).
 */
export function sidebarScope(chats: Chat[], search: Record<string, unknown>) {
  const dork = search.dork
  const selected = typeof dork === 'string' ? dork : undefined
  const open = chats.find((c) => c.id === selected)
  const orchestrators = chats.filter(isDork)
  const orchestratorIds = new Set(orchestrators.map((c) => c.id))
  const workersByOrchestrator = new Map<string, Chat[]>()
  const sessions: Chat[] = []
  for (const chat of chats) {
    if (isDork(chat)) continue
    if (chat.parentId && orchestratorIds.has(chat.parentId)) {
      const list = workersByOrchestrator.get(chat.parentId)
      if (list) list.push(chat)
      else workersByOrchestrator.set(chat.parentId, [chat])
    } else {
      sessions.push(chat)
    }
  }
  return { selected, open, orchestrators, workersByOrchestrator, sessions }
}

export function AppSidebar() {
  const dorks = useDorks(false)
  const github = useGithubRepos()
  const limits = useUsage()
  const archive = useArchiveDork()
  const client = useDorksClient()
  const builds = useBuilds()
  // Newest first by creation, never by activity: rows stay where they are until the owner drags them (ChatList remembers that order).
  const toChat = (d: NonNullable<typeof dorks>[number]): Chat => ({
    id: d.id,
    title: d.title,
    repo: d.repo,
    buildId: d.buildId,
    location: d.location,
    // A box changing size (Grow on Demand) is a turn carrying on: it reads as working.
    working: MOVING.has(d.state) || !!d.resizing,
    state: d.resizing && d.state !== 'error' ? 'working' : d.state,
    attention: d.needsAttention,
    error: d.state === 'error' ? d.error : undefined,
    unread: d.unread,
    prs: prsOf(d),
    icon: isDork(d) ? d.icon : undefined,
    faceSeed: d.faceSeed,
    mode: d.mode,
    parentId: d.parentId,
    createdBy: d.createdBy,
    people: d.people,
    lastActivityAt: d.lastActivityAt,
    archived: d.archived,
  })
  const chats: Chat[] = (dorks ?? []).toSorted((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id)).map(toChat)
  // Agents' changes waiting for the owner: a count beside Builds, so a proposal is found from anywhere.
  const team = useIsTeamOrg()
  const place = useCloudPlace()
  const reviews = (builds ?? []).reduce((n, b) => n + b.drafts.filter((d) => d.status === 'submitted').length, 0)
  const last = lastUsedBuild(sessionBuilds(builds), dorks)
  return (
    <ChatPrefetch.Provider value={client.prefetchDork.bind(client)}>
      <AppSidebarView
        chats={chats}
        chatsLoaded={dorks !== undefined}
        accounts={github}
        counts={{ '/builds': reviews }}
        sessionBuilds={builds}
        lastOpenKey={lastOpenKey(place?.cloud?.user?.id, place?.org?.id)}
        lastBuildSearch={last ? { ...last, location: 'cloud' } : undefined}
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

/**
 * Sessions without a listed build stay grouped by repository and place (docs/local-dorks.md, docs/mac-workers.md).
 * Alphabetical by repository name, a repository's Linux section before its Mac one and its local one, Other last. A Linux
 * section keeps the repository as its key (folded state and row order remembered from before local sessions). Once any session runs
 * locally (`placed`), every section says where its sessions run. A section is named by the repository alone (`dorks`), with its owner
 * only when two owners share the name.
 */
function repoSections(sessions: Chat[]) {
  const sections = new Map<string, { repo: string; location: DorkLocation; list: Chat[] }>()
  for (const chat of sessions) {
    const repo = chat.repo ?? ''
    const location = chat.location ?? 'cloud'
    const key = location === 'cloud' ? repo || 'other' : `${location}:${repo || 'other'}`
    const section = sections.get(key) ?? { repo, location, list: [] }
    section.list.push(chat)
    sections.set(key, section)
  }
  const groups = [...sections].sort(
    ([, a], [, b]) =>
      (a.repo === '' ? 1 : 0) - (b.repo === '' ? 1 : 0) || nameOf(a.repo).localeCompare(nameOf(b.repo)) || a.repo.localeCompare(b.repo) || PLACE_ORDER[a.location] - PLACE_ORDER[b.location],
  )
  const placed = groups.some(([, g]) => g.location !== 'cloud')
  const names = [...new Set(groups.map(([, g]) => g.repo))].map(nameOf)
  const label = (repo: string) => (!repo ? 'Other' : names.filter((n) => n === nameOf(repo)).length > 1 ? repo : nameOf(repo))
  return { groups, placed, label }
}

const PLACE_ORDER: Record<DorkLocation, number> = { cloud: 0, mac: 1, local: 2 }

const COLLAPSED_KEY = 'dorks.collapsed-repos'

/**
 * A launch (a cold start, a restart, an update's relaunch) lands on the bare dorks page: once the chats are listed, reopen the
 * chat that was open last (`restoreSearch`), unless the owner already went somewhere. True once that is settled.
 */
function useLaunchRestore(last: LastOpen, chats: Chat[], chatsLoaded: boolean): boolean {
  const navigate = useNavigate()
  const href = useLocation({ select: (l) => l.href })
  const first = useRef(href)
  const [launched, setLaunched] = useState(false)
  const started = useRef(false)
  useEffect(() => {
    if (!chatsLoaded || started.current) return
    started.current = true
    const target = href === first.current && /^\/dorks\/?$/.test(href) ? restoreSearch(last, chats) : undefined
    if (!target) return setLaunched(true)
    void navigate({ to: '/dorks', search: target, replace: true }).finally(() => setLaunched(true))
  }, [chatsLoaded, href, last, chats, navigate])
  return launched
}

function useCollapsedRepos() {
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
  const toggle = (repo: string, open: boolean) =>
    setCollapsed((prev) => {
      const next = new Set(prev)
      if (open) next.delete(repo)
      else next.add(repo)
      return next
    })
  return [collapsed, toggle] as const
}

/** The app's pages, under New worker. */
const PAGES = [
  { to: '/builds', label: 'Builds', icon: BoxIcon },
  { to: '/plugins', label: 'Plugins', icon: BlocksIcon },
] as const

/** A new worker's presets. */
type SessionSearch = { parent?: string; repo?: string; buildId?: string | null; location?: DorkLocation }
type SessionAction = { search: SessionSearch; label: string }

function NewSessionLink({
  search = {},
  label = 'New worker',
  active,
  icon,
  alwaysVisible,
  secondary,
}: {
  search?: SessionSearch
  label?: string
  active?: boolean
  icon?: boolean
  alwaysVisible?: boolean
  secondary?: boolean
}) {
  const { isMobile, setOpenMobile } = useSidebar()
  const link = useLinkProps({
    to: '/dorks',
    search,
    onClick: () => {
      if (isMobile) setOpenMobile(false)
    },
    // A fresh state on every click lets the same page visit focus the composer again.
    state: (prev) => ({ ...prev, visit: Date.now() }),
  })
  if (icon) {
    return (
      <Button
        variant="ghost"
        size="icon-sm"
        nativeButton={false}
        render={<a {...link} />}
        className={cn(SIDEBAR_ICON_BUTTON, 'shrink-0', !alwaysVisible && 'opacity-0 group-hover/section:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100')}
        aria-label={label}
        title={label}
      >
        <PlusIcon aria-hidden />
      </Button>
    )
  }
  return (
    <a {...link} className={cn(SIDEBAR_ROW, secondary && 'text-muted-foreground/60 focus-visible:text-foreground')} aria-current={active ? 'page' : undefined}>
      {/* The plus is a narrow glyph: drawn at 16px in the 14px column so it reads as wide as the page icons. */}
      <PlusIcon aria-hidden className="-mx-px size-4!" />
      {label}
    </a>
  )
}

/**
 * The app's sidebar: a 48px title bar (traffic lights, the toggle, back and forward); the org switcher, New worker and
 * the app's pages; then the Orchestrators section (each orchestrator with its child workers nested directly underneath)
 * and standalone workers grouped by build or repository and location. Settings and Help sit at the foot.
 */
export function AppSidebarView({
  chats,
  chatsLoaded = true,
  accounts,
  orderKey = 'dorks.chat-order',
  chatTo,
  usage,
  limits,
  version,
  onArchive,
  counts,
  switcher,
  sessionBuilds = [],
  lastOpenKey: storedKey = `${orderKey}.last-open`,
  lastBuildSearch,
}: {
  chats: Chat[]
  chatsLoaded?: boolean
  sessionBuilds?: BuildView[]
  /** Where the open chat is remembered (per account and org), for the next launch. */
  lastOpenKey?: string
  lastBuildSearch?: SessionSearch
  /** The org switcher at the top of the sidebar; a static one without it (demos). */
  switcher?: ReactNode
  /** A count beside a page in the nav (Builds: agents' changes to review); nothing when zero. */
  counts?: Partial<Record<(typeof PAGES)[number]['to'], number>>
  /** What the GitHub CLI's login can see (`GET /api/github/repos`). */
  accounts?: { login: string | null; orgs: string[]; repos: string[] }
  orderKey?: string
  chatTo?: ChatRoute
  usage?: ReactNode
  /** The agents' and Boat's usage, for the account menu's Usage. */
  limits?: Usage
  /** The running app's version (the desktop shell's), shown in the account menu. */
  version?: string
  /** Archives a chat from its row (hover button, right-click menu). */
  onArchive?: (id: string) => void
}) {
  const { pathname, search } = useLocation()
  const [last, remember] = useStoredValue<LastOpen>(storedKey, parseLastOpen)
  const { selected, open, orchestrators, workersByOrchestrator, sessions } = sidebarScope(chats, search as Record<string, unknown>)
  const launched = useLaunchRestore(last, chats, chatsLoaded)
  // Remember the open chat for the next launch once the chats are loaded and launch restore has settled.
  useEffect(() => {
    if (pathname !== '/dorks' || !chatsLoaded || !launched) return
    if (last.chat !== selected) remember(selected ? { chat: selected } : {})
  }, [pathname, selected, chatsLoaded, launched, last, remember])
  const [collapsed, toggle] = useCollapsedRepos()
  const rowLink = (active: boolean) => ({ 'data-active': active || undefined, 'aria-current': active ? ('page' as const) : undefined, className: SIDEBAR_ROW })
  const listProps = { orderKey, to: chatTo, activeId: selected, onArchive }
  return (
    <SidebarShell
      footer={
        <>
          {usage}
          <AccountMenu version={version} usage={limits} />
        </>
      }
    >
      <nav aria-label="App" className="flex shrink-0 flex-col gap-0.5">
        {switcher ?? <StaticOrgSwitcher login={accounts?.login} />}
        <NewSessionLink active={pathname === '/dorks' && !selected} />
        {PAGES.map(({ to, label, icon: Icon }) => (
          <Link key={to} to={to} {...rowLink(pathname === to)}>
            <Icon />
            {label}
            {!!counts?.[to] && <CountBadge count={counts[to]} label={`${counts[to]} to review`} className="ms-auto" />}
          </Link>
        ))}
      </nav>
      <OrchestratorsSection
        orchestrators={orchestrators}
        workersByOrchestrator={workersByOrchestrator}
        loaded={chatsLoaded}
        open={!collapsed.has('orchestrators')}
        onOpenChange={(isOpen) => toggle('orchestrators', isOpen)}
        listProps={listProps}
      />
      <SessionsSection builds={sessionBuilds} sessions={sessions} focused={open} lastBuildSearch={lastBuildSearch} loaded={chatsLoaded} collapsed={collapsed} toggle={toggle} listProps={listProps} />
    </SidebarShell>
  )
}

function OrchestratorsSection({
  orchestrators,
  workersByOrchestrator,
  loaded,
  open,
  onOpenChange,
  listProps,
}: {
  orchestrators: Chat[]
  workersByOrchestrator: Map<string, Chat[]>
  loaded: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
  listProps: Omit<React.ComponentProps<typeof ChatList>, 'chats'>
}) {
  const { isMobile, setOpenMobile } = useSidebar()
  const startNew = () => {
    if (isMobile) setOpenMobile(false)
    openNewDork()
  }
  const addButton = (
    <Button
      variant="ghost"
      size="icon-sm"
      onClick={startNew}
      className={cn(SIDEBAR_ICON_BUTTON, 'shrink-0 opacity-0 group-hover/section:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100')}
      aria-label="New orchestrator"
      title="New orchestrator"
    >
      <PlusIcon aria-hidden />
    </Button>
  )
  return (
    <Group id="orchestrators" label="Orchestrators" open={open} onOpenChange={onOpenChange} action={addButton}>
      {orchestrators.length > 0 || !loaded ? (
        <ChatList
          {...listProps}
          chats={orchestrators}
          orderKey={`${listProps.orderKey}.orchestrators`}
          renderAfter={(orch) => {
            const children = workersByOrchestrator.get(orch.id)
            if (!children?.length) return null
            return (
              <div className="mt-0.5 ml-3 flex flex-col gap-0.5 border-l border-border/60 pl-2">
                <ChatList {...listProps} chats={children} orderKey={`${listProps.orderKey}.orch.${orch.id}`} />
              </div>
            )
          }}
        />
      ) : (
        <button type="button" onClick={startNew} className={cn(SIDEBAR_ROW, 'text-muted-foreground/60 focus-visible:text-foreground')}>
          <PlusIcon aria-hidden className="-mx-px size-4!" />
          New orchestrator
        </button>
      )}
    </Group>
  )
}

function focusedSessionSearch(chat: Chat | undefined, builds: BuildView[]): SessionSearch | undefined {
  if (!chat) return undefined
  if ((chat.location === 'local' || chat.location === 'mac') && chat.repo) return { repo: chat.repo, buildId: null, location: chat.location }
  const build = builds.find((b) => b.id === chat.buildId)
  if (build?.image && build.repos.length > 0) return { repo: chat.repo, buildId: build.id, location: 'cloud' }
  if (!chat.buildId && chat.repo) return { repo: chat.repo, buildId: null, location: 'cloud' }
  return undefined
}

/**
 * Build groups shown in the worker list: builds with active workers, or ready builds where a new worker can start.
 * Unconfigured builds with no workers stay on the Builds page instead of showing a "Set up build" link among workers.
 */
export function buildSections(builds: BuildView[], sessions: Chat[]) {
  return builds
    .toSorted((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
    .flatMap((build) => {
      const list = sessions.filter((c) => c.buildId === build.id && c.location !== 'local')
      const search: SessionSearch = { buildId: build.id, repo: list[0]?.repo || undefined, location: 'cloud' }
      const add = build.image && build.repos.length > 0 ? { search, label: `New worker in ${build.name}` } : undefined
      if (list.length === 0 && !add) return []
      return [{ build, key: `build:${build.id}`, list, search, add }]
    })
}

function SessionsSection({
  builds,
  sessions,
  focused,
  lastBuildSearch,
  loaded,
  collapsed,
  toggle,
  listProps,
}: {
  builds: BuildView[]
  sessions: Chat[]
  focused?: Chat
  lastBuildSearch?: SessionSearch
  loaded: boolean
  collapsed: Set<string>
  toggle: (id: string, open: boolean) => void
  listProps: Omit<React.ComponentProps<typeof ChatList>, 'chats'>
}) {
  const { isMobile, setOpenMobile } = useSidebar()
  const navigate = useNavigate()
  const sections = buildSections(builds, sessions)
  const ids = new Set(builds.map((b) => b.id))
  const unbuilt = sessions.filter((c) => c.location === 'local' || !c.buildId || !ids.has(c.buildId))
  const { groups, placed, label } = repoSections(unbuilt)
  const groupState = (id: string) => ({ id, open: !collapsed.has(id), onOpenChange: (open: boolean) => toggle(id, open) })
  const listFor = (id: string, list: Chat[]) => <ChatList {...listProps} chats={list} orderKey={`${listProps.orderKey}.${id}`} />
  const search = focusedSessionSearch(focused, builds) ?? lastBuildSearch ?? {}
  const go = (to: '/dorks' | '/sessions', opts: { search?: SessionSearch; hash?: string }) => {
    if (isMobile) setOpenMobile(false)
    void navigate({ to, ...opts, state: (prev) => ({ ...prev, visit: Date.now(), sessionsVisit: Date.now() }) })
  }
  const groupMenu = (add?: SessionAction) => (event: React.MouseEvent) =>
    openContextMenu(event, [
      ...(add ? [{ label: add.label, onSelect: () => go('/dorks', { search: add.search }) }, 'separator' as const] : []),
      { label: 'All workers', onSelect: () => go('/sessions', { hash: '' }) },
      { label: 'Archived workers', onSelect: () => go('/sessions', { hash: 'archived' }) },
    ])
  return (
    <div className="flex shrink-0 flex-col gap-4">
      {loaded && groups.length === 0 && sections.length === 0 && <NewSessionLink search={search} secondary />}
      {sections.map(({ build, key, list, search, add }) => (
        <Group key={key} {...groupState(key)} label={build.name} add={add} onContextMenu={groupMenu(add)}>
          {list.length > 0 || !loaded ? listFor(key, list) : <NewSessionLink search={search} secondary />}
        </Group>
      ))}
      {groups.map(([key, { repo, location, list }]) => {
        const where = location === 'local' ? ` on ${HERE}` : location === 'mac' ? ' on a Mac' : placed ? ' on Ubuntu' : ''
        const search: SessionSearch = { repo, buildId: null, location }
        return (
          <Group
            key={key}
            {...groupState(key)}
            label={label(repo)}
            icon={placed ? LOCATION_ICONS[location] : undefined}
            title={repo ? `${repo}${where}` : undefined}
            navLabel={`${repo || 'Other chats'}${where}`}
            add={repo ? { search, label: `New worker in ${repo}${where}` } : undefined}
            onContextMenu={groupMenu(repo ? { search, label: `New worker in ${repo}${where}` } : undefined)}
          >
            {list.length === 0 ? <NewSessionLink search={search} secondary /> : listFor(key, list)}
          </Group>
        )
      })}
    </div>
  )
}

/**
 * A group of rows under a label that folds it shut (remembered), with a + on hover that starts a worker or orchestrator.
 */
function Group({
  id,
  label,
  icon: Icon,
  title,
  navLabel,
  add,
  action,
  count,
  open,
  onOpenChange,
  onContextMenu,
  emphasized,
  contentClassName = 'gap-0.5',
  children,
}: {
  id: string
  label: string
  /** Top-level labels use the foreground at medium weight. */
  emphasized?: boolean
  /** The gap between the group's children: rows sit 2px apart, nested groups 16px. */
  contentClassName?: string
  /** Where the section's sessions run, before its label: shown once some sessions run locally. */
  icon?: (typeof LOCATION_ICONS)[DorkLocation]
  title?: string
  navLabel?: string
  add?: SessionAction
  action?: ReactNode
  count?: number
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The header's right-click menu. */
  onContextMenu?: (event: React.MouseEvent) => void
  children: ReactNode
}) {
  const hasContent = Children.count(children) > 0
  return (
    <Collapsible data-group={id} open={open} onOpenChange={onOpenChange} render={<nav aria-label={navLabel ?? label} className="flex shrink-0 flex-col gap-0.5" />}>
      <div className={cn(SIDEBAR_SECTION, 'group/section pr-0.5 pl-0', emphasized && 'font-medium text-foreground')} title={title} onContextMenu={onContextMenu}>
        {hasContent ? (
          <CollapsibleTrigger className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-1 rounded-[6px] pl-2 text-left outline-none hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring">
            {Icon && <Icon aria-hidden className="size-3 shrink-0" />}
            <span className="min-w-0 truncate">{label}</span>
            {count !== undefined && <span className="shrink-0 tabular-nums">{count}</span>}
            <ChevronRightIcon aria-hidden className={`size-3 shrink-0 transition-transform duration-150 motion-reduce:transition-none ${open ? 'rotate-90' : ''}`} />
          </CollapsibleTrigger>
        ) : (
          <span className="flex-1 pl-2">{label}</span>
        )}
        {add && <NewSessionLink {...add} icon alwaysVisible={!!action} />}
        {action}
      </div>
      <CollapsibleContent className={`flex flex-col ${contentClassName}`}>{children}</CollapsibleContent>
    </Collapsible>
  )
}
