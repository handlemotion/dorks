import { Children, useEffect, useRef, useState, type ReactNode } from 'react'
import { Link, useLinkProps, useLocation, useNavigate } from '@tanstack/react-router'
import { BlocksIcon, BoxIcon, ChevronRightIcon, ClockFadingIcon, EllipsisIcon, PlusIcon } from 'lucide-react'
import type { DorkLocation, DorkState } from '@dorks/shared'
import type { BuildView, Usage } from '@dorks/client'
import { useAutomations, useBuilds, useDorks, useDorksClient, useGithubRepos, useSettings, useUsage } from '@dorks/client/react'
import { cn } from '@dorks/ui/cn'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@dorks/ui/collapsible'
import { Button } from '@dorks/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLinkItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@dorks/ui/dropdown-menu'
import { FluidHoverHighlight } from '@dorks/ui/fluid-hover-highlight'
import { Sidebar, useSidebar } from '@dorks/ui/sidebar'
import { toast } from 'sonner'
import { useArchiveDork } from '../lib/archive'
import { lastUsedBuild, sessionBuilds } from '../lib/lastEnvironment'
import { isFree } from '../lib/onboarding'
import { AccountMenu } from './AccountMenu'
import { PeopleMenuHost } from './ChatPeople'
import { ChatList, ChatPrefetch, type Chat, type ChatPr, type ChatRoute, type PrState } from './ChatList'
import { OrgSwitcher, StaticOrgSwitcher } from './OrgSwitcher'
import { SIDEBAR_ICON_BUTTON, SIDEBAR_ROW, SIDEBAR_SECTION } from './sidebarChrome'
import { HistoryButtons, TITLEBAR_AFTER_TOGGLE } from './WindowControls'
import { useCloudPlace, useIsTeamOrg } from './CloudPlace'
import { HERE, LOCATION_ICONS } from './LocationMenu'
import { UpdatePrompt } from './UpdatePrompt'
import { shellConfig } from '../lib/desktop'
import { useRowHover } from './useRowHover'
import { openContextMenu } from '../lib/contextMenu'
import { groupIsVisible, SessionGroupsDialog, useSessionGroupVisibility, type GroupVisibility, type SessionGroupOption } from './SessionGroupsDialog'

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

function newRepositoryLocation(settings: ReturnType<typeof useSettings>): DorkLocation | undefined {
  if (!settings?.local?.available) return
  return settings.sandboxes?.available === false ? 'local' : settings.defaultLocation
}

export function AppSidebar() {
  const dorks = useDorks(false)
  const github = useGithubRepos()
  const limits = useUsage()
  const archive = useArchiveDork()
  const client = useDorksClient()
  const builds = useBuilds()
  // Newest first by creation, never by activity: rows stay where they are until the owner drags them (ChatList remembers that order).
  const chats: Chat[] = (dorks ?? [])
    .toSorted((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id))
    .map((d) => ({
      id: d.id,
      title: d.title,
      repo: d.repo,
      buildId: d.buildId,
      location: d.location,
      working: MOVING.has(d.state),
      state: d.state,
      attention: d.needsAttention,
      unread: d.unread,
      prs: prsOf(d),
      mode: d.mode,
      parentId: d.parentId,
      createdBy: d.createdBy,
      people: d.people,
    }))
  // Agents' changes waiting for the owner: a count beside Builds, so a proposal is found from anywhere.
  // Automations are a team's: a personal org has no server that is always on to run them (this Mac sleeps, goes offline).
  // Until a personal org's existing ones are deleted, the page stays so they can still be paused or deleted.
  const team = useIsTeamOrg()
  const existing = (useAutomations()?.length ?? 0) > 0
  // Builds are cloud images, and Dorks Free runs chats on this Mac only (no sandboxes): the page shows once sandboxes are allowed,
  // or while the workspace still has builds from before, so they can still be deleted.
  const settings = useSettings()
  const place = useCloudPlace()
  const buildsShown = !settings || !isFree(settings) || !!builds?.length
  const reviews = (builds ?? []).reduce((n, b) => n + b.drafts.filter((d) => d.status === 'submitted').length, 0)
  const last = lastUsedBuild(sessionBuilds(builds), dorks)
  return (
    <ChatPrefetch.Provider value={client.prefetchDork.bind(client)}>
      <AppSidebarView
        chats={chats}
        chatsLoaded={dorks !== undefined}
        accounts={github}
        counts={{ '/builds': reviews }}
        automations={team || existing}
        builds={buildsShown}
        sessionBuilds={builds}
        sessionGroupsKey={`dorks.session-groups.${place?.org?.id ?? 'home'}`}
        newRepoLocation={newRepositoryLocation(settings)}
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
 * Sessions without a listed build stay grouped by repository and place (docs/local-dorks.md).
 * Alphabetical by repository name, a repository's cloud section before its local one, Other last. A cloud
 * section keeps the repository as its key (folded state and row order remembered from before local sessions). Once any session runs
 * locally (`placed`), every section says where its sessions run. A section is named by the repository alone (`dorks`), with its owner
 * only when two owners share the name.
 */
function repoSections(sessions: Chat[], emptyRepos: string[], emptyLocation: DorkLocation) {
  const sections = new Map<string, { repo: string; location: DorkLocation; list: Chat[] }>()
  for (const repo of emptyRepos) {
    const key = emptyLocation === 'local' ? `local:${repo}` : repo
    sections.set(key, { repo, location: emptyLocation, list: [] })
  }
  for (const chat of sessions) {
    const repo = chat.repo ?? ''
    const location = chat.location ?? 'cloud'
    const key = location === 'local' ? `local:${repo || 'other'}` : repo || 'other'
    const section = sections.get(key) ?? { repo, location, list: [] }
    section.list.push(chat)
    sections.set(key, section)
  }
  const groups = [...sections].sort(
    ([, a], [, b]) =>
      (a.repo === '' ? 1 : 0) - (b.repo === '' ? 1 : 0) ||
      nameOf(a.repo).localeCompare(nameOf(b.repo)) ||
      a.repo.localeCompare(b.repo) ||
      (a.location === 'local' ? 1 : 0) - (b.location === 'local' ? 1 : 0),
  )
  const placed = groups.some(([, g]) => g.location === 'local')
  const names = [...new Set(groups.map(([, g]) => g.repo))].map(nameOf)
  const label = (repo: string) => (!repo ? 'Other' : names.filter((n) => n === nameOf(repo)).length > 1 ? repo : nameOf(repo))
  return { groups, placed, label }
}

const COLLAPSED_KEY = 'dorks.collapsed-repos'

/** The repository sections folded shut, remembered per browser. */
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

/** The app's pages, under New session. */
const PAGES = [
  { to: '/builds', label: 'Builds', icon: BoxIcon },
  { to: '/automations', label: 'Automations', icon: ClockFadingIcon },
  { to: '/plugins', label: 'Plugins', icon: BlocksIcon },
] as const

type SessionSearch = { repo?: string; buildId?: string | null; location?: DorkLocation; mode?: 'nerd' }
type SessionAction = { search: SessionSearch; label: string }

/**
 * Empty places in the Nerds strip: dashed, unfilled circles with a plus, each starting a new nerd. Five while there are none, so the
 * strip reads as room for them; one after the nerds once there are some.
 */
function NewNerdSlots({ count }: { count: number }) {
  const { isMobile, setOpenMobile } = useSidebar()
  const link = useLinkProps({
    to: '/dorks',
    search: { mode: 'nerd' },
    onClick: () => {
      if (isMobile) setOpenMobile(false)
    },
    state: (prev) => ({ ...prev, visit: Date.now() }),
  })
  return Array.from({ length: count }, (_, i) => (
    <a
      key={i}
      {...link}
      // One stop for the keyboard and screen readers; the rest are the same link, for the pointer.
      aria-label={i === 0 ? 'New nerd' : undefined}
      aria-hidden={i === 0 ? undefined : true}
      tabIndex={i === 0 ? undefined : -1}
      title="New nerd"
      className="flex size-8 shrink-0 items-center justify-center rounded-full border border-dashed border-muted-foreground/35 text-muted-foreground/60 transition-colors outline-offset-2 hover:border-muted-foreground/70 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
    >
      <PlusIcon aria-hidden className="size-3.5" />
    </a>
  ))
}

function NewSessionLink({
  search = {},
  label = search.mode === 'nerd' ? 'New nerd' : 'New session',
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
    <a {...link} className={cn(SIDEBAR_ROW, secondary && 'text-muted-foreground focus-visible:text-foreground')} aria-current={active ? 'page' : undefined}>
      {/* The plus is a narrow glyph: drawn at 16px in the 14px column so it reads as wide as the page icons. */}
      <PlusIcon aria-hidden className="-mx-px size-4!" />
      {label}
    </a>
  )
}

/**
 * The app's sidebar: a 48px title bar (traffic lights, the toggle, back and forward); the org switcher (where
 * you work), the Mac the org is connected to when it has several, New session and the app's pages, then the Nerds strip, then the code
 * sessions under a Sessions label, grouped by build or, for sessions on the base machine and this computer, by repository and location.
 * Each session group folds shut and remembers it,
 * each group reorderable and remembering its order; the account menu (the owner's avatar) at the foot. Rows are 30px, 2px apart, with one hover fill springing between them; groups are 16px apart. It sits
 * in a resizable panel (see AppFrame); on phones it is shadcn's sheet.
 */
/** The sidebar from props alone. `usage` is the slot above the account menu: the live update prompt in the app, static data (or nothing) in demos. */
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
  automations = true,
  builds = true,
  sessionBuilds = [],
  sessionGroupsKey = `${orderKey}.session-groups`,
  newRepoLocation,
  lastBuildSearch,
}: {
  chats: Chat[]
  chatsLoaded?: boolean
  /** Whether the nav lists Automations: only a team org runs them (a personal org has no always-on server). */
  automations?: boolean
  /** Whether the nav lists Builds: only where sessions may run in sandboxes (Dorks Free runs them on this Mac, builds are cloud images). */
  builds?: boolean
  sessionBuilds?: BuildView[]
  sessionGroupsKey?: string
  newRepoLocation?: DorkLocation
  lastBuildSearch?: SessionSearch
  /** The org switcher (OrgSwitcher); a static Personal row without one (demos). */
  switcher?: ReactNode
  /** A count beside a page in the nav (Builds: agents' changes to review); nothing when zero. */
  counts?: Partial<Record<(typeof PAGES)[number]['to'], number>>
  /** What the GitHub CLI's login can see (`GET /api/github/repos`): the account menu shows its login. */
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
  const { isMobile } = useSidebar()
  const { pathname, search } = useLocation()
  const dork = (search as { dork?: unknown }).dork
  const selected = typeof dork === 'string' ? dork : undefined
  // A worker open full screen keeps its dork highlighted: workers have no rows of their own.
  const activeId = chats.find((c) => c.id === selected)?.parentId ?? selected
  // The nerds in their own group, then the code sessions by repository (docs/modes.md). A nerd's workers live inside it, not in the
  // sidebar.
  const nerds = chats.filter((c) => c.mode === 'nerd' && !c.parentId)
  const sessions = chats.filter((c) => c.mode !== 'nerd' && !c.parentId)
  const [collapsed, toggle] = useCollapsedRepos()
  const hover = useRowHover()
  const rowLink = (active: boolean) => ({ 'data-active': active || undefined, 'aria-current': active ? ('page' as const) : undefined, className: SIDEBAR_ROW })
  return (
    // In a resizable panel on desktop (the frame sizes it), shadcn's sheet on phones.
    <Sidebar collapsible={isMobile ? 'offcanvas' : 'none'} className={isMobile ? undefined : 'h-full w-full'}>
      <div data-app-sidebar className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden text-foreground">
        {/* The title bar: the traffic lights and the floating toggle (AppFrame) sit over its start, back and forward at its end. */}
        <div data-tauri-drag-region="deep" className="flex h-12 shrink-0 items-center gap-0.5 pr-1.5" style={{ paddingLeft: isMobile ? 6 : TITLEBAR_AFTER_TOGGLE }}>
          <div data-tauri-drag-region className="h-full min-w-2 flex-1" />
          {!isMobile && <HistoryButtons />}
        </div>
        <div ref={hover.containerRef} className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden px-1.5 pb-1.5">
          <FluidHoverHighlight className="z-0 rounded-[6px] bg-(--app-sidebar-hover)" rect={hover.rect} session={hover.session} />
          <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-x-hidden overflow-y-auto overscroll-y-none">
            <nav aria-label="App" className="flex shrink-0 flex-col gap-0.5">
              <div className="flex min-w-0 items-center gap-0.5">{switcher ?? <StaticOrgSwitcher login={accounts?.login} />}</div>
              <NewSessionLink active={pathname === '/dorks' && !activeId} />
              {PAGES.filter((page) => (automations || page.to !== '/automations') && (builds || page.to !== '/builds')).map(({ to, label, icon: Icon }) => (
                <Link key={to} to={to} {...rowLink(pathname === to)}>
                  <Icon />
                  {label}
                  {!!counts?.[to] && (
                    <span
                      aria-label={`${counts[to]} to review`}
                      className="ms-auto flex h-4 min-w-4 items-center justify-center rounded-full bg-brand px-1 text-[11px] leading-none text-brand-foreground tabular-nums"
                    >
                      {counts[to]}
                    </span>
                  )}
                </Link>
              ))}
            </nav>
            <nav aria-label="Nerds" className="flex shrink-0 items-center gap-2 overflow-x-auto px-2 py-1">
              {nerds.length > 0 && <ChatList chats={nerds} orderKey={`${orderKey}.nerds`} to={chatTo} activeId={activeId} spheres />}
              <NewNerdSlots count={nerds.length > 0 ? 1 : 5} />
            </nav>
            <SessionsSection
              key={sessionGroupsKey}
              storageKey={sessionGroupsKey}
              builds={sessionBuilds}
              repositories={accounts?.repos}
              newRepoLocation={newRepoLocation}
              sessions={sessions}
              focused={chats.find((c) => c.id === selected)}
              lastBuildSearch={lastBuildSearch}
              loaded={chatsLoaded}
              collapsed={collapsed}
              toggle={toggle}
              listProps={{ orderKey, to: chatTo, activeId, onArchive }}
            />
          </div>
          <div className="flex shrink-0 flex-col gap-2 pt-1.5">
            {usage}
            <AccountMenu version={version} usage={limits} />
          </div>
        </div>
      </div>
    </Sidebar>
  )
}

function focusedSessionSearch(chat: Chat | undefined, builds: BuildView[]): SessionSearch | undefined {
  if (!chat) return undefined
  if (chat.location === 'local' && chat.repo) return { repo: chat.repo, buildId: null, location: 'local' }
  const build = builds.find((b) => b.id === chat.buildId)
  if (build?.image && build.repos.length > 0) return { repo: chat.repo, buildId: build.id, location: 'cloud' }
  if (!chat.buildId && chat.repo) return { repo: chat.repo, buildId: null, location: 'cloud' }
  return undefined
}

const repoOptionId = (repo: string) => `repo:${repo.toLowerCase()}`

function repoOptions(repos: string[], builds: BuildView[], sessions: Chat[], unbuilt: Chat[]): SessionGroupOption[] {
  const automatic = new Set(unbuilt.map((chat) => repoOptionId(chat.repo ?? '')))
  const labels = new Map<string, string>()
  for (const repo of [...sessions.map((chat) => chat.repo), ...builds.flatMap((build) => build.repos.map((r) => r.repo)), ...repos]) {
    if (repo) labels.set(repoOptionId(repo), repo)
  }
  return [...labels].map(([id, label]) => ({ id, label, visibleByDefault: automatic.has(id) })).sort((a, b) => a.label.localeCompare(b.label))
}

function SessionsSection({
  storageKey,
  builds,
  repositories = [],
  newRepoLocation,
  sessions,
  focused,
  lastBuildSearch,
  loaded,
  collapsed,
  toggle,
  listProps,
}: {
  storageKey: string
  builds: BuildView[]
  repositories?: string[]
  newRepoLocation?: DorkLocation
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
  const [customizing, setCustomizing] = useState(false)
  const noFocus = useRef<HTMLButtonElement>(null)
  const [visibility, saveVisibility] = useSessionGroupVisibility(storageKey)
  const sortedBuilds = builds
    .toSorted((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
    .map((build) => ({ build, option: { id: `build:${build.id}`, label: build.name, visibleByDefault: true } }))
  const visibleBuilds = sortedBuilds.filter(({ option }) => groupIsVisible(visibility, option))
  const ids = new Set(builds.map((b) => b.id))
  const unbuilt = sessions.filter((c) => c.location === 'local' || !c.buildId || !ids.has(c.buildId))
  const options = repoOptions(repositories, builds, sessions, unbuilt)
  const visibleRepos = new Set(options.filter((option) => groupIsVisible(visibility, option)).map((option) => option.id))
  const emptyRepos = options.filter((option) => !option.visibleByDefault && visibleRepos.has(option.id)).map((option) => option.label)
  const { groups, placed, label } = repoSections(
    unbuilt.filter((c) => !c.repo || visibleRepos.has(repoOptionId(c.repo))),
    emptyRepos,
    newRepoLocation ?? 'cloud',
  )
  const groupState = (id: string) => ({ id, open: !collapsed.has(id), onOpenChange: (open: boolean) => toggle(id, open) })
  const listFor = (id: string, list: Chat[]) => <ChatList {...listProps} chats={list} orderKey={`${listProps.orderKey}.${id}`} />
  const search = focusedSessionSearch(focused, builds) ?? lastBuildSearch ?? {}
  const go = (to: '/dorks' | '/sessions', opts: { search?: SessionSearch; hash?: string }) => {
    if (isMobile) setOpenMobile(false)
    void navigate({ to, ...opts, state: (prev) => ({ ...prev, visit: Date.now(), sessionsVisit: Date.now() }) })
  }
  // A group header's right-click menu holds what the Sessions header used to: its new session, the session lists and Customize.
  const groupMenu = (add?: SessionAction) => (event: React.MouseEvent) =>
    openContextMenu(event, [
      ...(add ? [{ label: add.label, onSelect: () => go('/dorks', { search: add.search }) }, 'separator' as const] : []),
      { label: 'All sessions', onSelect: () => go('/sessions', { hash: '' }) },
      { label: 'Archived sessions', onSelect: () => go('/sessions', { hash: 'archived' }) },
      'separator',
      { label: 'Customize sidebar', onSelect: () => setCustomizing(true) },
    ])
  return (
    <div className="flex shrink-0 flex-col gap-4">
      {customizing && (
        <SessionGroupsDialog
          builds={sortedBuilds.map(({ option }) => option)}
          repos={options}
          visibility={visibility}
          onSave={saveVisibility}
          onClose={() => setCustomizing(false)}
          menuRef={noFocus}
        />
      )}
      {loaded && groups.length === 0 && visibleBuilds.length === 0 && <NewSessionLink search={search} secondary />}
      {visibleBuilds.map(({ build, option: { id: key } }) => {
        const list = sessions.filter((c) => c.buildId === build.id && c.location !== 'local')
        const search: SessionSearch = { buildId: build.id, location: 'cloud' }
        const add = build.image && build.repos.length > 0 ? { search, label: `New session in ${build.name}` } : undefined
        return (
          <Group key={key} {...groupState(key)} label={build.name} add={add} onContextMenu={groupMenu(add)}>
            {list.length > 0 || !loaded ? (
              listFor(key, list)
            ) : add ? (
              <NewSessionLink search={search} secondary />
            ) : (
              <Link to="/builds" search={{ build: build.id }} className={SIDEBAR_ROW} onClick={() => isMobile && setOpenMobile(false)}>
                <BoxIcon aria-hidden />
                Set up build
              </Link>
            )}
          </Group>
        )
      })}
      {groups.map(([key, { repo, location, list }]) => {
        const where = location === 'local' ? ` on ${HERE}` : placed ? ' in the cloud' : ''
        const search: SessionSearch = { repo, buildId: null, location }
        return (
          <Group
            key={key}
            {...groupState(key)}
            label={label(repo)}
            icon={placed ? LOCATION_ICONS[location] : undefined}
            title={repo ? `${repo}${where}` : undefined}
            navLabel={`${repo || 'Other chats'}${where}`}
            add={repo ? { search, label: `New session in ${repo}${where}` } : undefined}
            onContextMenu={groupMenu(repo ? { search, label: `New session in ${repo}${where}` } : undefined)}
          >
            {list.length === 0 ? <NewSessionLink search={search} secondary /> : listFor(key, list)}
          </Group>
        )
      })}
    </div>
  )
}

/**
 * A group of rows (or of other groups) under a label that folds it shut (remembered), with a + on hover that starts a session for the
 * group (a repository's, or a nerd).
 */
function Group({
  id,
  label,
  icon: Icon,
  title,
  navLabel,
  add,
  action,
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
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The header's right-click menu. */
  onContextMenu?: (event: React.MouseEvent) => void
  children: ReactNode
}) {
  const hasContent = Children.count(children) > 0
  return (
    <Collapsible data-group={id} open={open} onOpenChange={onOpenChange} render={<nav aria-label={navLabel ?? label} className="flex shrink-0 flex-col gap-0.5" />}>
      <div className={cn(SIDEBAR_SECTION, 'group/section pr-1 pl-0', emphasized && 'font-medium text-foreground')} title={title} onContextMenu={onContextMenu}>
        {hasContent ? (
          <CollapsibleTrigger className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-1 rounded-[6px] pl-2 text-left outline-none hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring">
            {Icon && <Icon aria-hidden className="size-3 shrink-0" />}
            <span className="min-w-0 truncate">{label}</span>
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
