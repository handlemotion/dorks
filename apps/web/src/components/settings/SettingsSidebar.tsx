import { Link, useCanGoBack, useLocation, useRouter } from '@tanstack/react-router'
import { ChevronLeftIcon } from '@dorks/ui/icons'
import { SidebarShell } from '../SidebarShell'
import { cn } from '@dorks/ui/cn'
import { SIDEBAR_ROW, SIDEBAR_ROW_HUG, SIDEBAR_SECTION } from '../sidebarChrome'
import { WEB_CHROME } from '../WindowControls'
import { PAGES, pageShows, useSettingsWhere, type SettingsPageDef } from './pages'

/**
 * The sidebar while in settings, after Omni's: the app sidebar's shell (SidebarShell: its title bar, fill, hover and, in the Mac app, its
 * glass) listing settings instead of sessions. Back to app at the top, then the pages under Personal and Workspace: only those that work where the app is.
 * Moving between settings pages replaces the history entry, so Back to app (and the title bar's Back) returns to where the app was.
 */
export function SettingsSidebar() {
  const router = useRouter()
  const canGoBack = useCanGoBack()
  const where = useSettingsWhere()
  const shown = PAGES.filter((p) => pageShows(p, where))
  const back = (
    <Link
      to="/dorks"
      search={{}}
      className={cn(SIDEBAR_ROW, WEB_CHROME && SIDEBAR_ROW_HUG)}
      onClick={(e) => {
        if (!canGoBack) return
        e.preventDefault()
        router.history.back()
      }}
    >
      <ChevronLeftIcon />
      Back to app
    </Link>
  )
  return (
    <SidebarShell lead={back}>
      {!WEB_CHROME && (
        <nav aria-label="Settings" className="flex shrink-0 flex-col gap-0.5">
          {back}
        </nav>
      )}
      {/* In a browser Back to app is in the top row: the same 16px before the first group as between groups. */}
      <Group className={WEB_CHROME ? 'mt-3.5' : undefined} label="Personal" pages={shown.filter((p) => p.group === 'personal')} />
      <Group label="Workspace" pages={shown.filter((p) => p.group === 'workspace')} />
    </SidebarShell>
  )
}

function Group({ label, pages, className }: { label: string; pages: SettingsPageDef[]; className?: string }) {
  return (
    <nav aria-label={label} className={cn('flex shrink-0 flex-col gap-0.5', className)}>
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
