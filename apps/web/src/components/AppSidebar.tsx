import { Children, useEffect, useState, type ReactNode } from 'react'
import { Link, useLinkProps, useLocation, useNavigate } from '@tanstack/react-router'
import { useRef } from 'react'
import { BlocksIcon, BoxIcon, ChevronRightIcon, PlusIcon, UsersRoundIcon } from 'lucide-react'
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
import { HERE, LOCATION_ICONS } from './LocationMenu'
import { openContextMenu } from '../lib/contextMenu'
import { groupIsVisible, SessionGroupsDialog, useSessionGroupVisibility, type SessionGroupOption } from './SessionGroupsDialog'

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
        builds={builds}
        repositories={github?.repos}
        sessionGroupsKey={`dorks.session-groups.${place?.org?.id ?? 'home'}`}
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

/** What the balls and pages count: the scopes waiting on the owner, the workers that do, and how many workers each dork runs. */
function scopeCounts(chats: Chat[]) {
  const running = new Map<string, number>()
  for (const c of chats) if (c.parentId) running.set(c.parentId, (running.get(c.parentId) ?? 0) + 1)
  return {
    needsYou: new Set(chats.filter((c) => c.attention).map(scopeOf)),
    workersNeedYou: chats.filter((c) => !isDork(c) && c.attention).length,
    running,
  }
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
  builds = [],
  repositories,
  sessionGroupsKey = `${orderKey}.session-groups`,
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
  /** The org's builds: the first groups of a scope's workers. */
  builds?: BuildView[]
  /** What the GitHub login can see: repositories Customize sidebar can show as empty groups. */
  repositories?: string[]
  /** Where Customize sidebar keeps which builds and repositories show. */
  sessionGroupsKey?: string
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
  const { needsYou, workersNeedYou, running } = scopeCounts(chats)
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
        <DorkBalls groups={ballGroups(dorks, layout.layout)} scope={shown} onPick={pick} needsYou={needsYou} workers={running} />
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
        <BuildGroups
          key={`${sessionGroupsKey}:${shown}`}
          storageKey={sessionGroupsKey}
          scope={shown}
          builds={builds}
          repositories={repositories}
          workers={scoped}
          loaded={chatsLoaded}
          listProps={listProps}
        />
      </SidebarShell>
      <SectionDialogHost api={layout} />
    </SidebarLayoutContext.Provider>
  )
}

/** New session, No dork's first row: the full form for a worker of the owner's own (repository, build, model). */
function NewSessionRow({ active, secondary, search }: { active?: boolean; secondary?: boolean; search?: SessionSearch }) {
  const { isMobile, setOpenMobile } = useSidebar()
  const link = useLinkProps({
    to: '/dorks',
    search: { ...search, mode: 'code' },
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

/** Where the workers of a group start: a build (and a repository in it), or a repository on the base machine or this computer. */
type SessionSearch = { repo?: string; buildId?: string | null; location?: DorkLocation }
type SessionAction = { search: SessionSearch; label: string }

/** The name of an `owner/name` repository. */
const nameOf = (repo: string) => repo.slice(repo.indexOf('/') + 1)

/**
 * Workers without a listed build, grouped by repository and place (docs/local-dorks.md): alphabetical by repository name, a
 * repository's cloud group before its local one, Other last. Once any worker runs locally (`placed`), every group says where its
 * workers run. A group is named by the repository alone (`dorks`), with its owner only when two owners share the name.
 */
function repoSections(sessions: Chat[], emptyRepos: string[]) {
  const sections = new Map<string, { repo: string; location: DorkLocation; list: Chat[] }>()
  for (const repo of emptyRepos) sections.set(repo, { repo, location: 'cloud', list: [] })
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

const repoOptionId = (repo: string) => `repo:${repo.toLowerCase()}`

/** Customize sidebar's repositories: every one a worker, a build or the GitHub login names; those with workers show by default. */
function repoOptions(repos: string[], builds: BuildView[], workers: Chat[], unbuilt: Chat[]): SessionGroupOption[] {
  const automatic = new Set(unbuilt.map((chat) => repoOptionId(chat.repo ?? '')))
  const labels = new Map<string, string>()
  for (const repo of [...workers.map((chat) => chat.repo), ...builds.flatMap((build) => build.repos.map((r) => r.repo)), ...repos]) {
    if (repo) labels.set(repoOptionId(repo), repo)
  }
  return [...labels].map(([id, label]) => ({ id, label, visibleByDefault: automatic.has(id) })).sort((a, b) => a.label.localeCompare(b.label))
}

/**
 * The **build groups** (docs/modes.md, "App"), the ADE's way of listing coding work: the picked scope's workers grouped by the build
 * they run on, then the rest by repository and place, each group folding shut (remembered) and keeping its own row order. In No dork
 * every build shows, an empty one with New session (or Set up build while it has no image) and each group's header has a + that starts
 * a worker there; a dork's scope shows only the groups its workers are in, since the dork starts them. A header's right click holds its
 * New session, Workers, Archived and Customize sidebar, which picks the builds and repositories that show.
 */
function BuildGroups({
  storageKey,
  scope,
  builds,
  repositories = [],
  workers,
  loaded,
  listProps,
}: {
  storageKey: string
  scope: SidebarScope
  builds: BuildView[]
  repositories?: string[]
  workers: Chat[]
  loaded: boolean
  listProps: Omit<React.ComponentProps<typeof ChatList>, 'chats'>
}) {
  const { isMobile, setOpenMobile } = useSidebar()
  const navigate = useNavigate()
  const [collapsed, toggle] = useCollapsed()
  const [customizing, setCustomizing] = useState(false)
  const noFocus = useRef<HTMLButtonElement>(null)
  const [visibility, saveVisibility] = useSessionGroupVisibility(storageKey)
  const own = scope === 'none'
  const sortedBuilds = builds
    .toSorted((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
    .map((build) => ({ build, option: { id: `build:${build.id}`, label: build.name, visibleByDefault: true } }))
  const ids = new Set(builds.map((b) => b.id))
  const unbuilt = workers.filter((c) => c.location === 'local' || !c.buildId || !ids.has(c.buildId))
  const options = repoOptions(repositories, builds, workers, unbuilt)
  const visibleRepos = new Set(options.filter((option) => groupIsVisible(visibility, option)).map((option) => option.id))
  const emptyRepos = own ? options.filter((option) => !option.visibleByDefault && visibleRepos.has(option.id)).map((option) => option.label) : []
  const { groups, placed, label } = repoSections(
    unbuilt.filter((c) => !c.repo || visibleRepos.has(repoOptionId(c.repo))),
    emptyRepos,
  )
  const buildGroups = sortedBuilds
    .filter(({ option }) => groupIsVisible(visibility, option))
    .map(({ build, option }) => ({ build, key: option.id, list: workers.filter((c) => c.buildId === build.id && c.location !== 'local') }))
    .filter(({ list }) => own || list.length > 0)
  const go = (to: '/dorks' | '/sessions', opts: { search?: SessionSearch; hash?: string }) => {
    if (isMobile) setOpenMobile(false)
    void navigate({ to, ...opts, state: (prev) => ({ ...prev, visit: Date.now(), sessionsVisit: Date.now() }) })
  }
  const groupMenu = (add?: SessionAction) => (event: React.MouseEvent) =>
    openContextMenu(event, [
      ...(add ? [{ label: add.label, onSelect: () => go('/dorks', { search: { ...add.search, mode: 'code' } as SessionSearch }) }, 'separator' as const] : []),
      { label: 'All workers', onSelect: () => go('/sessions', { hash: '' }) },
      { label: 'Archived workers', onSelect: () => go('/sessions', { hash: 'archived' }) },
      'separator',
      { label: 'Customize sidebar', onSelect: () => setCustomizing(true) },
    ])
  const groupState = (id: string) => ({ id, open: !collapsed.has(id), onOpenChange: (open: boolean) => toggle(id, open) })
  const listFor = (id: string, list: Chat[]) => <ChatList {...listProps} chats={list} orderKey={`${listProps.orderKey}.${scope}.${id}`} />
  if (loaded && !own && workers.length === 0) return <p className="px-2 text-xs leading-5 text-muted-foreground">Message it a goal. The workers it runs show here, grouped by build.</p>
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
      {buildGroups.map(({ build, key, list }) => {
        const search: SessionSearch = { buildId: build.id, repo: list[0]?.repo || build.repos[0]?.repo, location: 'cloud' }
        const add = own && build.image && build.repos.length > 0 ? { search, label: `New session in ${build.name}` } : undefined
        return (
          <Group key={key} {...groupState(key)} label={build.name} icon={BoxIcon} title={`Build: ${build.name}`} add={add} onContextMenu={groupMenu(add)}>
            {list.length > 0 || !loaded ? (
              listFor(key, list)
            ) : add ? (
              <NewSessionRow search={search} secondary />
            ) : (
              <Link to="/settings/builds" search={{ build: build.id }} className={`${SIDEBAR_ROW} text-muted-foreground`} onClick={() => isMobile && setOpenMobile(false)}>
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
        const add = own && repo ? { search, label: `New session in ${repo}${where}` } : undefined
        return (
          <Group
            key={key}
            {...groupState(`repo:${key}`)}
            label={label(repo)}
            icon={placed ? LOCATION_ICONS[location] : undefined}
            title={repo ? `${repo}${where}` : undefined}
            navLabel={`${repo || 'Other workers'}${where}`}
            add={add}
            onContextMenu={groupMenu(add)}
          >
            {list.length === 0 ? <NewSessionRow search={search} secondary /> : listFor(key, list)}
          </Group>
        )
      })}
    </div>
  )
}

/**
 * A group of rows under a label that folds it shut (remembered), with a + on hover that starts a worker in the group (No dork's
 * groups) and the group's right-click menu.
 */
function Group({
  id,
  label,
  icon: Icon,
  title,
  navLabel,
  add,
  open,
  onOpenChange,
  onContextMenu,
  children,
}: {
  id: string
  label: string
  /** A build's box, or where a repository's workers run once some run locally. */
  icon?: React.ComponentType<{ className?: string; 'aria-hidden'?: boolean }>
  title?: string
  navLabel?: string
  add?: SessionAction
  open: boolean
  onOpenChange: (open: boolean) => void
  onContextMenu?: (event: React.MouseEvent) => void
  children: ReactNode
}) {
  const hasContent = Children.count(children) > 0
  return (
    <Collapsible data-group={id} open={open} onOpenChange={onOpenChange} render={<nav aria-label={navLabel ?? label} className="flex shrink-0 flex-col gap-0.5" />}>
      <div className={cn(SIDEBAR_SECTION, 'group/section pr-0.5 pl-0')} title={title} onContextMenu={onContextMenu}>
        {hasContent ? (
          <CollapsibleTrigger className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-1 rounded-[6px] pl-2 text-left outline-none hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring">
            {Icon && <Icon aria-hidden className="size-3 shrink-0" />}
            <span className="min-w-0 truncate">{label}</span>
            <ChevronRightIcon aria-hidden className={`size-3 shrink-0 transition-transform duration-150 motion-reduce:transition-none ${open ? 'rotate-90' : ''}`} />
          </CollapsibleTrigger>
        ) : (
          <span className="flex-1 pl-2">{label}</span>
        )}
        {add && <NewSessionIcon {...add} />}
      </div>
      <CollapsibleContent className="flex flex-col gap-0.5">{children}</CollapsibleContent>
    </Collapsible>
  )
}

/** A group header's +: a new worker in the group's build or repository, shown on hover. */
function NewSessionIcon({ search, label }: SessionAction) {
  const { isMobile, setOpenMobile } = useSidebar()
  const link = useLinkProps({
    to: '/dorks',
    search: { ...search, mode: 'code' },
    onClick: () => {
      if (isMobile) setOpenMobile(false)
    },
    state: (prev) => ({ ...prev, visit: Date.now() }),
  })
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      nativeButton={false}
      render={<a {...link} />}
      className={cn(SIDEBAR_ICON_BUTTON, 'shrink-0 opacity-0 group-hover/section:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100')}
      aria-label={label}
      title={label}
    >
      <PlusIcon aria-hidden />
    </Button>
  )
}
