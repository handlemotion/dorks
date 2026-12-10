import { Children, useEffect, useState, type ReactNode } from 'react'
import { Link, useLocation, useNavigate } from '@tanstack/react-router'
import { BlocksIcon, ChevronRightIcon, PlusIcon } from 'lucide-react'
import { primaryDork, type DorkState } from '@dorks/shared'
import type { Usage } from '@dorks/client'
import { useDorks, useDorksClient, useGithubRepos, useUsage } from '@dorks/client/react'
import { cn } from '@dorks/ui/cn'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@dorks/ui/collapsible'
import { Button } from '@dorks/ui/button'
import { useSidebar } from '@dorks/ui/sidebar'
import { toast } from 'sonner'
import { useArchiveDork } from '../lib/archive'
import { isDork } from '../lib/screenKind'
import { SidebarLayoutContext, useSidebarLayout, type SidebarLayoutApi } from '../lib/sidebarSections'
import { AccountMenu } from './AccountMenu'
import { PeopleMenuHost } from './ChatPeople'
import { ChatList, ChatPrefetch, type Chat, type ChatRoute } from './ChatList'
import { askSection, SectionDialogHost } from './DorkSections'
import { openNewDork } from './NewDorkDialog'
import { OrgSwitcher, StaticOrgSwitcher } from './OrgSwitcher'
import { SIDEBAR_ICON_BUTTON, SIDEBAR_ROW, SIDEBAR_SECTION } from './sidebarChrome'
import { useCloudPlace, useIsTeamOrg } from './CloudPlace'
import { UpdatePrompt } from './UpdatePrompt'
import { shellConfig } from '../lib/desktop'
import { SidebarShell } from './SidebarShell'
import { openContextMenu, type ContextMenuItem } from '../lib/contextMenu'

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
  // The primary (marked by the server, else the oldest dork) leads the list.
  const primary = primaryDork(dorks)?.id
  // Workers the owner should look at: the Workers link counts those waiting on them.
  const workersNeedYou = (dorks ?? []).filter((d) => !isDork(d) && d.needsAttention).length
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
        workersNeedYou={workersNeedYou}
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

/**
 * The title bar's +, after back and forward: New dork, a dialog that asks its name and what it is for and starts it (NewDorkDialog).
 * A coding worker starts from the Workers page (New coding worker).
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
 * The app's sidebar, a list of dorks only (docs/modes.md, "App"), like a list of conversations: New dork (+) in the title bar, the
 * Workers link, then the dorks, each a 60px row with its face, name, when it last did something and its last words. The primary dork
 * first, then pinned dorks, the owner's own sections and the rest under Dorks; a row's right click pins it or moves it to a section
 * (lib/sidebarSections.ts), and each section folds shut and keeps its own row order. Workers have no rows: they live inside their dork
 * and on the Workers page. The foot holds where you work (the org switcher), Settings and the version. Builds, Automations and Plugins
 * live in Settings. It sits in a resizable panel (see AppFrame); on phones it is shadcn's sheet.
 *
 * `usage` is the slot above the foot: the live update prompt in the app, static data (or nothing) in demos.
 */
export function AppSidebarView({
  chats,
  chatsLoaded = true,
  workersNeedYou = 0,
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
  /** Workers waiting on the owner, the Workers link's count. */
  workersNeedYou?: number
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
  const { search } = useLocation()
  const dork = (search as { dork?: unknown }).dork
  const selected = typeof dork === 'string' ? dork : undefined
  // A worker open full screen keeps its dork highlighted: workers have no rows of their own.
  const activeId = chats.find((c) => c.id === selected)?.parentId ?? selected
  const layout = useSidebarLayout(sectionsKey)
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
        <WorkersLink needYou={workersNeedYou} />
        <DorkSections dorks={chats.filter(isDork)} loaded={chatsLoaded} layout={layout} listProps={{ orderKey, to: chatTo, activeId, onArchive }} />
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
  const primary = dorks.find((c) => c.primary)
  const pinned = new Set(layout.pinned)
  const listed = (c: Chat) => c !== primary
  const inSection = (c: Chat) => !pinned.has(c.id) && layout.placed[c.id]
  const pinnedDorks = layout.pinned.map((id) => dorks.find((c) => c.id === id && listed(c))).filter((c): c is Chat => !!c)
  const rest = dorks.filter((c) => listed(c) && !pinned.has(c.id) && !inSection(c))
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
        { label: 'New dork…', onSelect: () => openNewDork() },
        'separator',
        { label: 'Workers', onSelect: () => go('') },
        { label: 'Archived', onSelect: () => go('archived') },
      ])
  const groupState = (id: string) => ({ id, open: !collapsed.has(id), onOpenChange: (open: boolean) => toggle(id, open) })
  const list = (id: string, chats: Chat[]) => <ChatList {...listProps} chats={chats} orderKey={`${listProps.orderKey}.${id}`} />
  // With nothing pinned and no sections, the dorks are one plain list under no label.
  const labelled = pinnedDorks.length > 0 || layout.sections.length > 0
  return (
    <div className="flex shrink-0 flex-col gap-4">
      {primary && (
        <nav aria-label="Your primary dork" data-group="primary" className="flex shrink-0 flex-col gap-0.5">
          {list('primary', [primary])}
        </nav>
      )}
      {pinnedDorks.length > 0 && (
        <Group {...groupState('pinned')} label="Pinned" onContextMenu={menu()}>
          {list('pinned', pinnedDorks)}
        </Group>
      )}
      {layout.sections.map((section) => {
        const chats = dorks.filter((c) => listed(c) && inSection(c) === section.id)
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
      {loaded && dorks.length === 0 && <p className="px-2 text-xs leading-5 text-muted-foreground">Your dorks show here. Your first one is your primary: home opens it.</p>}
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

/**
 * The Workers page (docs/modes.md, "Workers"), the one place every coding worker is listed, above the dorks like a messages app's
 * top row. Its count is the workers waiting on the owner.
 */
function WorkersLink({ needYou }: { needYou: number }) {
  const { isMobile, setOpenMobile } = useSidebar()
  const { pathname } = useLocation()
  const active = pathname === '/sessions'
  return (
    <nav aria-label="Pages" className="-mb-2 flex shrink-0 flex-col">
      <Link
        to="/sessions"
        state={(prev) => ({ ...prev, visit: Date.now(), sessionsVisit: Date.now() })}
        onClick={() => isMobile && setOpenMobile(false)}
        aria-current={active ? 'page' : undefined}
        className={`${SIDEBAR_ROW} h-9 gap-2.5 rounded-[10px] px-2`}
      >
        <BlocksIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <span className="flex-1 truncate">Workers</span>
        {needYou > 0 && (
          <span className="rounded-full bg-foreground px-1.5 text-xs leading-5 font-medium text-background tabular-nums" aria-label={`${needYou} need you`}>
            {needYou}
          </span>
        )}
      </Link>
    </nav>
  )
}
