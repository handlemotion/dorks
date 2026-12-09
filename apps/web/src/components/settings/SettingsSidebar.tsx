import { Link, useCanGoBack, useLocation, useRouter } from '@tanstack/react-router'
import { BlocksIcon, BoxIcon, ChevronLeftIcon, ClockFadingIcon } from 'lucide-react'
import { useAutomations, useBuilds } from '@dorks/client/react'
import { useIsTeamOrg } from '../CloudPlace'
import { SidebarShell } from '../SidebarShell'
import { SIDEBAR_ROW, SIDEBAR_SECTION } from '../sidebarChrome'
import { PAGES, pageShows, useSettingsWhere, type SettingsPageDef } from './pages'

/**
 * The sidebar while in settings, after Omni's: the app sidebar's shell (SidebarShell: its title bar, fill, hover and, in the Mac app, its
 * glass) listing settings instead of sessions. Back to app at the top, then what dorks run with (Plugins, Builds, Automations: their own
 * pages, moved here from the app sidebar), then the pages under Personal and Workspace: only those that work where the app is.
 * Moving between settings pages replaces the history entry, so Back to app (and the title bar's Back) returns to where the app was.
 */
export function SettingsSidebar() {
  const router = useRouter()
  const canGoBack = useCanGoBack()
  const where = useSettingsWhere()
  const shown = PAGES.filter((p) => pageShows(p, where))
  return (
    <SidebarShell>
      <nav aria-label="Settings" className="flex shrink-0 flex-col gap-0.5">
        <Link
          to="/dorks"
          search={{}}
          className={SIDEBAR_ROW}
          onClick={(e) => {
            if (!canGoBack) return
            e.preventDefault()
            router.history.back()
          }}
        >
          <ChevronLeftIcon />
          Back to app
        </Link>
      </nav>
      <DorkPages />
      <Group label="Personal" pages={shown.filter((p) => p.group === 'personal')} />
      <Group label="Workspace" pages={shown.filter((p) => p.group === 'workspace')} />
    </SidebarShell>
  )
}

/**
 * What dorks run with: Plugins (MCP servers and skills), Builds (machine setups, with a count of agents' changes to review) and
 * Automations (only a team runs them: a personal org has no always-on server; kept while a personal org still has some to pause or delete).
 */
function DorkPages() {
  const { pathname } = useLocation()
  const builds = useBuilds()
  const team = useIsTeamOrg()
  const automations = team || (useAutomations()?.length ?? 0) > 0
  const reviews = (builds ?? []).reduce((n, b) => n + b.drafts.filter((d) => d.status === 'submitted').length, 0)
  const row = (to: string) => ({ 'data-active': pathname === to || undefined, 'aria-current': pathname === to ? ('page' as const) : undefined, className: SIDEBAR_ROW })
  return (
    <nav aria-label="Dorks" className="flex shrink-0 flex-col gap-0.5">
      <div className={SIDEBAR_SECTION}>Dorks</div>
      <Link to="/settings/plugins" replace {...row('/settings/plugins')}>
        <BlocksIcon />
        Plugins
      </Link>
      <Link to="/settings/builds" replace {...row('/settings/builds')}>
        <BoxIcon />
        Builds
        {reviews > 0 && (
          <span
            aria-label={`${reviews} to review`}
            className="ms-auto flex h-4 min-w-4 items-center justify-center rounded-full bg-brand px-1 text-[11px] leading-none text-brand-foreground tabular-nums"
          >
            {reviews}
          </span>
        )}
      </Link>
      {automations && (
        <Link to="/settings/automations" replace {...row('/settings/automations')}>
          <ClockFadingIcon />
          Automations
        </Link>
      )}
    </nav>
  )
}

function Group({ label, pages }: { label: string; pages: SettingsPageDef[] }) {
  return (
    <nav aria-label={label} className="flex shrink-0 flex-col gap-0.5">
      <div className={SIDEBAR_SECTION}>{label}</div>
      {pages.map((p) => (
        <PageLink key={p.id} page={p} />
      ))}
    </nav>
  )
}

function PageLink({ page }: { page: SettingsPageDef }) {
  const { pathname } = useLocation()
  const active = pathname === `/settings/${page.id}`
  return (
    <Link to="/settings/$page" params={{ page: page.id }} replace data-active={active || undefined} aria-current={active ? 'page' : undefined} className={SIDEBAR_ROW}>
      {page.icon}
      <span className="min-w-0 truncate">{page.title}</span>
    </Link>
  )
}
