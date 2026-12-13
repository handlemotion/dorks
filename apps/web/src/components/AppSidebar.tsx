import { Children, useEffect, useRef, useState, type ReactNode } from 'react'
import { Link, useLinkProps, useLocation, useNavigate } from '@tanstack/react-router'
import { BlocksIcon, BoxIcon, ChevronRightIcon, PlusIcon } from 'lucide-react'
import { primaryDork, type DorkLocation, type DorkState } from '@dorks/shared'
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
import { ProfileSwitcher } from './ProfileBar'
import { DorkFace } from './DorkFace'
import { dorkIconState } from './DorkIcon'
import { faceSeedOf } from '../lib/faceSeed'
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
import { groupIsVisible, SessionGroupsDialog, useSessionGroupVisibility, type SessionGroupOption } from './SessionGroupsDialog'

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
 * Resolved: its work is over (not moving, not failed, not waiting on the owner) and every pull request it opened is merged or closed.
 * Under a dork it leaves its build group for the Done group; a chat with no pull request stays where it is until it is archived.
 */
function isResolved(c: Chat): boolean {
  if (c.working || c.attention || c.state === 'error' || !c.prs?.length) return false
  return c.prs.every((p) => p.state === 'merged' || p.state === 'closed')
}

/** A dork's Done group: its resolved workers and its archived ones, newest first. */
function doneOf(chats: Chat[], archivedChats: Chat[], inScope: (c: Chat) => boolean): Chat[] {
  return [...chats.filter((c) => inScope(c) && isResolved(c)), ...archivedChats.filter(inScope)].toSorted((a, b) => (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0))
}

/**
 * What the sidebar shows: the chat open in the main area, the picked dork, the dorks for the profile bar, then the picked dork's
 * sessions split into active and Done. Every member has a dork (docs/modes.md, "Base dork"), so a dork is always picked once there is
 * one. On the dorks page the URL picks it (a dork's chat or one of its workers open, or `parent` for a new session in it); with none
 * there, and on every other page (Builds, Plugins, Settings), the one picked last (`remembered`, kept across reloads), else the
 * primary (the first of `chats`). A remembered selection that is no dork (the old personal profile, a dork since deleted) falls back
 * to the primary too. Sessions with no dork (an automation's, or ones made before every worker had a dork) show under the primary.
 */
export function sidebarScope(chats: Chat[], archivedChats: Chat[], search: Record<string, unknown>, at?: { pathname: string; remembered?: string }) {
  const dork = search.dork
  const selected = typeof dork === 'string' ? dork : undefined
  // An archived worker open in the main area still picks its dork, so its row shows in that dork's Done group.
  const open = chats.find((c) => c.id === selected) ?? archivedChats.find((c) => c.id === selected)
  // The picked dork: its own chat open, or one of its workers (which keeps its profile picked and its row in the list).
  const parent = search.parent
  const inDork = !open && typeof parent === 'string' ? chats.find((c) => c.id === parent && isDork(c))?.id : undefined
  const fromUrl = open && isDork(open) ? open.id : (open?.parentId ?? inDork)
  const dorks = chats.filter(isDork)
  const primary = dorks[0]?.id
  const keep = at?.remembered && dorks.some((c) => c.id === at.remembered) ? at.remembered : undefined
  const pickedDork = (at && at.pathname !== '/dorks' ? undefined : fromUrl) ?? keep ?? primary
  // The sessions by build and repository (docs/modes.md, "App"): the picked dork's workers, and under the primary those with no dork.
  // With no dork at all yet (the list still loading its base dork), the sessions with none.
  const inScope = (c: Chat) => !isDork(c) && (pickedDork ? c.parentId === pickedDork || (pickedDork === primary && !c.parentId) : !c.parentId)
  // Under a dork, active workers sit in their build and repository groups and resolved and archived ones in one Done group under them,
  // newest first.
  const sessions = chats.filter((c) => inScope(c) && !(pickedDork && isResolved(c)))
  const done = pickedDork ? doneOf(chats, archivedChats, inScope) : []
  return { selected, open, pickedDork, dorks, sessions, done }
}

export function AppSidebar() {
  const dorks = useDorks(false)
  const archivedDorks = useDorks(true)
  const github = useGithubRepos()
  const limits = useUsage()
  const archive = useArchiveDork()
  const client = useDorksClient()
  const builds = useBuilds()
  // The primary dork (marked by the server, else the oldest) leads the profiles.
  const primary = primaryDork(dorks)?.id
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
  const chats: Chat[] = (dorks ?? []).toSorted((a, b) => Number(b.id === primary) - Number(a.id === primary) || b.createdAt - a.createdAt || a.id.localeCompare(b.id)).map(toChat)
  // Archived workers: the Done group of the dork that ran them.
  const archivedChats = (archivedDorks ?? []).filter((d) => !isDork(d)).map(toChat)
  // Agents' changes waiting for the owner: a count beside Builds, so a proposal is found from anywhere.
  const team = useIsTeamOrg()
  const place = useCloudPlace()
  const reviews = (builds ?? []).reduce((n, b) => n + b.drafts.filter((d) => d.status === 'submitted').length, 0)
  const last = lastUsedBuild(sessionBuilds(builds), dorks)
  return (
    <ChatPrefetch.Provider value={client.prefetchDork.bind(client)}>
      <AppSidebarView
        chats={chats}
        archivedChats={archivedChats}
        chatsLoaded={dorks !== undefined}
        accounts={github}
        counts={{ '/builds': reviews }}
        sessionBuilds={builds}
        sessionGroupsKey={`dorks.session-groups.${place?.org?.id ?? 'home'}`}
        lastOpenKey={lastOpenKey(place?.cloud?.user?.id, place?.org?.id)}
        lastBuildSearch={last ? { ...last, location: 'cloud' } : undefined}
        // In a team, the org's server answers with the GitHub accounts its Dorks GitHub App is installed on: the first stands in for a missing logo.
        switcher={<OrgSwitcher foot login={github?.login} owner={team ? github?.orgs[0] : null} />}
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
function repoSections(sessions: Chat[], emptyRepos: string[], emptyLocation: DorkLocation) {
  const sections = new Map<string, { repo: string; location: DorkLocation; list: Chat[] }>()
  for (const repo of emptyRepos) {
    const key = emptyLocation === 'cloud' ? repo : `${emptyLocation}:${repo}`
    sections.set(key, { repo, location: emptyLocation, list: [] })
  }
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

/** The repository sections folded shut, remembered per browser. */
/**
 * A launch (a cold start, a restart, an update's relaunch) lands on the bare dorks page: once the chats are listed, reopen the profile
 * and chat that were open last (`restoreSearch`), unless the owner already went somewhere. True once that is settled.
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

/** The app's pages, under New session. Automations became routines in each dork's Details (docs/automations.md). */
const PAGES = [
  { to: '/builds', label: 'Builds', icon: BoxIcon },
  { to: '/plugins', label: 'Plugins', icon: BlocksIcon },
] as const

/** A new session's presets; `parent`: started in that dork's workspace, as its worker. */
type SessionSearch = { parent?: string; repo?: string; buildId?: string | null; location?: DorkLocation }
type SessionAction = { search: SessionSearch; label: string }

/**
 * The picked dork's own chat, as a nav row: its face in a ball and its name, selected while its chat is open.
 */
function DorkRow({ chat, to = '/dorks' as ChatRoute, active }: { chat: Chat; to?: ChatRoute; active: boolean }) {
  const { isMobile, setOpenMobile } = useSidebar()
  const state = dorkIconState(chat.state, { working: chat.working, attention: chat.attention, unread: chat.unread })
  return (
    <Link to={to} search={{ dork: chat.id }} data-active={active || undefined} aria-current={active ? 'page' : undefined} onClick={() => isMobile && setOpenMobile(false)} className={SIDEBAR_ROW}>
      <DorkFace state={state} seed={faceSeedOf(chat)} size={16} className="-mx-px" />
      <span className="min-w-0 truncate">{chat.title}</span>
    </Link>
  )
}

function NewSessionLink({
  search = {},
  label = 'New session',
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
 * The app's sidebar: a 48px title bar (traffic lights, the toggle, back and forward); the picked dork's row (its chat), New session and
 * the app's pages, then the sessions grouped by build
 * or, for sessions on the base machine and this computer, by repository and location. With a dork picked (its chat or one of its
 * workers open, else the one picked last, else the primary), the groups list that dork's workers.
 * Each session group folds shut and remembers it,
 * each group reorderable and remembering its order; the account menu (the owner's avatar) at the foot. Rows are 30px, 2px apart, with one hover fill springing between them; groups are 16px apart. It sits
 * in a resizable panel (see AppFrame); on phones it is shadcn's sheet.
 */
/** The sidebar from props alone. `usage` is the slot above the account menu: the live update prompt in the app, static data (or nothing) in demos. */
export function AppSidebarView({
  chats,
  archivedChats = [],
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
  sessionGroupsKey = `${orderKey}.session-groups`,
  lastOpenKey: storedKey = `${orderKey}.last-open`,
  lastBuildSearch,
}: {
  chats: Chat[]
  /** Archived workers and chats, for the Done group. */
  archivedChats?: Chat[]
  chatsLoaded?: boolean
  sessionBuilds?: BuildView[]
  sessionGroupsKey?: string
  /** Where the picked profile and the open chat are remembered (per account and org), for the next launch. */
  lastOpenKey?: string
  lastBuildSearch?: SessionSearch
  /** The account button at the foot (OrgSwitcher with `foot`); a static one without it (demos). */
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
  const { pathname, search } = useLocation()
  const [last, remember] = useStoredValue<LastOpen>(storedKey, parseLastOpen)
  const { selected, open, pickedDork, dorks, sessions, done } = sidebarScope(chats, archivedChats, search as Record<string, unknown>, { pathname, remembered: last.dork })
  const launched = useLaunchRestore(last, chats, chatsLoaded)
  // The dorks page decides the profile and the chat; remember them for the other pages and the next launch (once the chats are there
  // to check them against, and once the launch has reopened what was open last).
  useEffect(() => {
    if (pathname !== '/dorks' || !chatsLoaded || !launched) return
    if (last.dork !== pickedDork || last.chat !== selected) remember({ ...(pickedDork ? { dork: pickedDork } : {}), ...(selected ? { chat: selected } : {}) })
  }, [pathname, pickedDork, selected, chatsLoaded, launched, last, remember])
  // New session always starts in a dork: a bare /dorks (a deleted chat, a launch with nothing to reopen) opens it in the picked one,
  // once the launch has reopened what was open last.
  const navigate = useNavigate()
  const bare = pathname === '/dorks' && !(search as Record<string, unknown>).dork && !(search as Record<string, unknown>).parent
  useEffect(() => {
    if (bare && chatsLoaded && launched && pickedDork) void navigate({ to: '/dorks', search: (prev) => ({ ...prev, parent: pickedDork }), replace: true })
  }, [bare, chatsLoaded, launched, pickedDork, navigate])
  const pickedChat = pickedDork ? dorks.find((d) => d.id === pickedDork) : undefined
  const [collapsed, toggle] = useCollapsedRepos()
  const rowLink = (active: boolean) => ({ 'data-active': active || undefined, 'aria-current': active ? ('page' as const) : undefined, className: SIDEBAR_ROW })
  return (
    <SidebarShell
      footer={
        <>
          {usage}
          <AccountMenu
            version={version}
            usage={limits}
            leading={switcher ?? <StaticOrgSwitcher foot login={accounts?.login} />}
            center={<ProfileSwitcher dorks={dorks} picked={pickedDork} orderKey={`${orderKey}.nerds`} to={chatTo} className="flex-1" />}
          />
        </>
      }
    >
      <nav aria-label="App" className="flex shrink-0 flex-col gap-0.5">
        {pickedChat && <DorkRow chat={pickedChat} to={chatTo} active={selected === pickedChat.id} />}
        <NewSessionLink search={pickedDork ? { parent: pickedDork } : {}} active={pathname === '/dorks' && !selected} />
        {PAGES.map(({ to, label, icon: Icon }) => (
          <Link key={to} to={to} {...rowLink(pathname === to)}>
            <Icon />
            {label}
            {!!counts?.[to] && <CountBadge count={counts[to]} label={`${counts[to]} to review`} className="ms-auto" />}
          </Link>
        ))}
      </nav>
      <SessionsSection
        key={`${sessionGroupsKey}:${pickedDork ?? ''}`}
        storageKey={sessionGroupsKey}
        builds={sessionBuilds}
        repositories={accounts?.repos}
        sessions={sessions}
        done={done}
        workersOf={pickedDork}
        focused={open}
        lastBuildSearch={lastBuildSearch}
        loaded={chatsLoaded}
        collapsed={collapsed}
        toggle={toggle}
        listProps={{ orderKey, to: chatTo, activeId: selected, onArchive }}
      />
    </SidebarShell>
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
  sessions,
  done = [],
  workersOf,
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
  sessions: Chat[]
  /** Resolved and archived sessions, newest first: one Done group at the bottom, shut until opened. */
  done?: Chat[]
  /** The dork whose workers these are: the same groups as the owner's own, and every New session and + starts a worker in that dork. */
  workersOf?: string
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
    'cloud',
  )
  const groupState = (id: string) => ({ id, open: !collapsed.has(id), onOpenChange: (open: boolean) => toggle(id, open) })
  const listFor = (id: string, list: Chat[]) => <ChatList {...listProps} chats={list} orderKey={`${listProps.orderKey}.${id}`} />
  // In a dork's workspace every new session is its worker.
  const inScope = (s: SessionSearch): SessionSearch => (workersOf ? { ...s, parent: workersOf } : s)
  const search = inScope(focusedSessionSearch(focused, builds) ?? lastBuildSearch ?? {})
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
        const search = inScope({ buildId: build.id, repo: list[0]?.repo || undefined, location: 'cloud' })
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
        const where = location === 'local' ? ` on ${HERE}` : location === 'mac' ? ' on a Mac' : placed ? ' on Ubuntu' : ''
        const search = inScope({ repo, buildId: null, location })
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
      {done.length > 0 && (
        // Shut by default: the remembered set holds it open (DONE_OPEN), not shut, unlike the other groups.
        <Group id="done" label="Done" count={done.length} open={collapsed.has(DONE_OPEN)} onOpenChange={(open) => toggle(DONE_OPEN, !open)} onContextMenu={groupMenu()}>
          <ChatList {...listProps} onArchive={undefined} chats={done} orderKey={`${listProps.orderKey}.done`} />
        </Group>
      )}
    </div>
  )
}

/** The Done group's open state, kept in the set of shut groups: present means open. */
const DONE_OPEN = 'done:open'

/**
 * A group of rows (or of other groups) under a label that folds it shut (remembered), with a + on hover that starts a session for the
 * group (a repository's or a build's).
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
  /** How many rows it holds, after its label (the Done group). */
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
