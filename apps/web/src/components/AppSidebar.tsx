import { Children, useEffect, useState, type ReactNode } from 'react'
import { useLinkProps, useLocation, useNavigate } from '@tanstack/react-router'
import { ChevronRightIcon, PlusIcon } from 'lucide-react'
import type { DorkState } from '@dorks/shared'
import type { Usage } from '@dorks/client'
import { useDorks, useDorksClient, useGithubRepos, useUsage } from '@dorks/client/react'
import { cn } from '@dorks/ui/cn'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@dorks/ui/collapsible'
import { Button } from '@dorks/ui/button'
import { useSidebar } from '@dorks/ui/sidebar'
import { toast } from 'sonner'
import { useArchiveDork } from '../lib/archive'
import { SidebarLayoutContext, useSidebarLayout, type SidebarLayoutApi } from '../lib/sidebarSections'
import { AccountMenu } from './AccountMenu'
import { PeopleMenuHost } from './ChatPeople'
import { ChatList, ChatPrefetch, type Chat, type ChatPr, type ChatRoute, type PrState } from './ChatList'
import { askSection, SectionDialogHost } from './DorkSections'
import { OrgSwitcher, StaticOrgSwitcher } from './OrgSwitcher'
import { SIDEBAR_ICON_BUTTON, SIDEBAR_SECTION } from './sidebarChrome'
import { useCloudPlace, useIsTeamOrg } from './CloudPlace'
import { UpdatePrompt } from './UpdatePrompt'
import { shellConfig } from '../lib/desktop'
import { SidebarShell } from './SidebarShell'
import { openContextMenu, type ContextMenuItem } from '../lib/contextMenu'

const PR_NUMBER = /\/pull\/(\d+)/

/** The session's pull requests; from an older server, which only names its latest, that one alone. */
function prsOf(d: { prs?: ChatPr[]; prUrl?: string; prState?: PrState }): ChatPr[] {
  if (d.prs?.length) return d.prs
  const n = d.prUrl && PR_NUMBER.exec(d.prUrl)?.[1]
  return n ? [{ number: Number(n), url: d.prUrl, state: d.prState }] : []
}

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
  // Newest first by creation, never by activity: rows stay where they are until the owner drags them (ChatList remembers that order).
  const chats: Chat[] = (dorks ?? [])
    .toSorted((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id))
    .map((d) => ({
      id: d.id,
      title: d.title,
      preview: d.statusNote || d.preview || undefined,
      at: d.lastActivityAt,
      repo: d.repo,
      buildId: d.buildId,
      location: d.location,
      working: MOVING.has(d.state),
      state: d.state,
      attention: d.needsAttention,
      unread: d.unread,
      prs: prsOf(d),
      icon: d.mode === 'nerd' ? d.icon : undefined,
      mode: d.mode,
      parentId: d.parentId,
      createdBy: d.createdBy,
      people: d.people,
    }))
  return (
    <ChatPrefetch.Provider value={client.prefetchDork.bind(client)}>
      <AppSidebarView
        chats={chats}
        chatsLoaded={dorks !== undefined}
        login={github?.login}
        sectionsKey={`dorks.sidebar-sections.${place?.org?.id ?? 'home'}`}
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

/** The sections folded shut, remembered per browser. */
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

type NewSearch = { mode?: 'nerd' }

/** A fresh link to a new dork (or nerd); a fresh state on every click lets the same page visit focus the composer again. */
function useNewDorkLink(search: NewSearch) {
  const { isMobile, setOpenMobile } = useSidebar()
  return useLinkProps({
    to: '/dorks',
    search,
    onClick: () => {
      if (isMobile) setOpenMobile(false)
    },
    state: (prev) => ({ ...prev, visit: Date.now() }),
  })
}

/**
 * The title bar's +, after back and forward: a new dork. Its right click also offers New nerd (a dork that plans and runs other dorks,
 * docs/crew.md). It shows as current while the new-dork page is open.
 */
function NewDorkButton({ active }: { active: boolean }) {
  const dork = useNewDorkLink({})
  const { isMobile, setOpenMobile } = useSidebar()
  const navigate = useNavigate()
  const start = (search: NewSearch) => () => {
    if (isMobile) setOpenMobile(false)
    void navigate({ to: '/dorks', search, state: (prev) => ({ ...prev, visit: Date.now() }) })
  }
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      nativeButton={false}
      render={<a {...dork} aria-current={active ? 'page' : undefined} />}
      onContextMenu={(event: React.MouseEvent) =>
        openContextMenu(event, [
          { label: 'New dork', onSelect: start({}) },
          { label: 'New nerd', onSelect: start({ mode: 'nerd' }) },
        ])
      }
      className={cn(SIDEBAR_ICON_BUTTON, 'aria-[current=page]:bg-foreground/[0.05] aria-[current=page]:text-foreground')}
      aria-label="New dork"
      title="New dork (right-click for a nerd)"
    >
      <PlusIcon />
    </Button>
  )
}

/**
 * The app's sidebar, a list of dorks (docs/modes.md, "App"), like a list of conversations: New dork (+, New nerd on its right click) in the
 * title bar, then the dorks, each a 60px row with its face, name, when it last did something and its last words. Pinned dorks first, then the owner's own sections, then the rest under Dorks; a row's right click pins it or
 * moves it to a section (lib/sidebarSections.ts), and each section folds shut and keeps its own row order. A nerd's workers live
 * inside it, not here. The foot holds where you work (the org switcher), Settings and the version. Builds, Automations and Plugins
 * live in Settings. It sits in a resizable panel (see AppFrame); on phones it is shadcn's sheet.
 *
 * `usage` is the slot above the foot: the live update prompt in the app, static data (or nothing) in demos.
 */
export function AppSidebarView({
  chats,
  chatsLoaded = true,
  login,
  orderKey = 'dorks.chat-order',
  sectionsKey = `${orderKey}.sections`,
  chatTo,
  usage,
  limits,
  version,
  onArchive,
  switcher,
}: {
  chats: Chat[]
  chatsLoaded?: boolean
  /** The GitHub CLI's login, for the personal org's picture when there is no switcher. */
  login?: string | null
  orderKey?: string
  /** Where the sections and pins are kept: per org in the app. */
  sectionsKey?: string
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
  const { pathname, search } = useLocation()
  const dork = (search as { dork?: unknown }).dork
  const selected = typeof dork === 'string' ? dork : undefined
  // A worker open full screen keeps its dork highlighted: workers have no rows of their own.
  const activeId = chats.find((c) => c.id === selected)?.parentId ?? selected
  const layout = useSidebarLayout(sectionsKey)
  return (
    <SidebarLayoutContext.Provider value={layout}>
      <SidebarShell
        actions={<NewDorkButton active={pathname === '/dorks' && !activeId} />}
        footer={
          <>
            {usage}
            <AccountMenu version={version} usage={limits} leading={switcher ?? <StaticOrgSwitcher login={login} />} />
          </>
        }
      >
        <DorkSections dorks={chats.filter((c) => !c.parentId)} loaded={chatsLoaded} layout={layout} listProps={{ orderKey, to: chatTo, activeId, onArchive }} />
      </SidebarShell>
      <SectionDialogHost api={layout} />
    </SidebarLayoutContext.Provider>
  )
}

function DorkSections({ dorks, loaded, layout: api, listProps }: { dorks: Chat[]; loaded: boolean; layout: SidebarLayoutApi; listProps: Omit<React.ComponentProps<typeof ChatList>, 'chats'> }) {
  const { isMobile, setOpenMobile } = useSidebar()
  const navigate = useNavigate()
  const [collapsed, toggle] = useCollapsed()
  const { layout } = api
  const pinned = new Set(layout.pinned)
  const inSection = (c: Chat) => !pinned.has(c.id) && layout.placed[c.id]
  const pinnedDorks = layout.pinned.map((id) => dorks.find((c) => c.id === id)).filter((c): c is Chat => !!c)
  const rest = dorks.filter((c) => !pinned.has(c.id) && !inSection(c))
  const go = (hash: string) => {
    if (isMobile) setOpenMobile(false)
    void navigate({ to: '/sessions', hash, state: (prev) => ({ ...prev, visit: Date.now(), sessionsVisit: Date.now() }) })
  }
  // Every header's right-click menu: what that section can do, then New section and the full lists.
  const menu =
    (own: ContextMenuItem[] = []) =>
    (event: React.MouseEvent) =>
      openContextMenu(event, [
        ...own,
        'separator',
        { label: 'New section…', onSelect: () => askSection({ kind: 'new' }) },
        { label: 'New nerd', onSelect: () => void navigate({ to: '/dorks', search: { mode: 'nerd' }, state: (prev) => ({ ...prev, visit: Date.now() }) }) },
        'separator',
        { label: 'All dorks', onSelect: () => go('') },
        { label: 'Archived dorks', onSelect: () => go('archived') },
      ])
  const groupState = (id: string) => ({ id, open: !collapsed.has(id), onOpenChange: (open: boolean) => toggle(id, open) })
  const list = (id: string, chats: Chat[]) => <ChatList {...listProps} chats={chats} orderKey={`${listProps.orderKey}.${id}`} />
  // With nothing pinned and no sections, the dorks are one plain list under no label.
  const labelled = pinnedDorks.length > 0 || layout.sections.length > 0
  return (
    <div className="flex shrink-0 flex-col gap-4">
      {pinnedDorks.length > 0 && (
        <Group {...groupState('pinned')} label="Pinned" onContextMenu={menu()}>
          {list('pinned', pinnedDorks)}
        </Group>
      )}
      {layout.sections.map((section) => {
        const chats = dorks.filter((c) => inSection(c) === section.id)
        return (
          <Group
            key={section.id}
            {...groupState(`section:${section.id}`)}
            label={section.name}
            onContextMenu={menu([
              { label: 'Rename section…', onSelect: () => askSection({ kind: 'rename', section: section.id, name: section.name }) },
              { label: 'Delete section', onSelect: () => api.remove(section.id) },
            ])}
          >
            {chats.length > 0 ? list(`section.${section.id}`, chats) : <p className="px-2 py-1 text-xs text-muted-foreground/70">Right-click a dork to move it here</p>}
          </Group>
        )
      })}
      {labelled ? (
        rest.length > 0 && (
          <Group {...groupState('dorks')} label="Dorks" onContextMenu={menu()}>
            {list('dorks', rest)}
          </Group>
        )
      ) : (
        <nav aria-label="Dorks" className="flex shrink-0 flex-col gap-0.5">
          {list('dorks', rest)}
        </nav>
      )}
      {loaded && dorks.length === 0 && <p className="px-2 text-xs leading-5 text-muted-foreground">Your dorks show here. Start one for anything: code, research, a standing job.</p>}
    </div>
  )
}

/** A section of rows under a label that folds it shut (remembered); right-clicking the label opens the section's menu. */
function Group({
  id,
  label,
  open,
  onOpenChange,
  onContextMenu,
  children,
}: {
  id: string
  label: string
  open: boolean
  onOpenChange: (open: boolean) => void
  onContextMenu?: (event: React.MouseEvent) => void
  children: ReactNode
}) {
  const hasContent = Children.count(children) > 0
  return (
    <Collapsible data-group={id} open={open} onOpenChange={onOpenChange} render={<nav aria-label={label} className="flex shrink-0 flex-col gap-0.5" />}>
      <div className={cn(SIDEBAR_SECTION, 'group/section pr-0.5 pl-0')} onContextMenu={onContextMenu}>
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
