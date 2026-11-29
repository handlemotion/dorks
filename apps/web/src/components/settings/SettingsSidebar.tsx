import { Link, useCanGoBack, useLocation, useRouter } from '@tanstack/react-router'
import { ChevronLeftIcon } from 'lucide-react'
import { FluidHoverHighlight } from '@dorks/ui/fluid-hover-highlight'
import { Sidebar, useSidebar } from '@dorks/ui/sidebar'
import { SIDEBAR_ROW, SIDEBAR_SECTION } from '../sidebarChrome'
import { useRowHover } from '../useRowHover'
import { PAGES, pageShows, useSettingsWhere, type SettingsPageDef } from './pages'
import { pageAccess, useSettingsAccess } from './access'

/**
 * The sidebar while in settings, after Omni's: it takes the app sidebar's place with the same chrome (48px title bar, 30px rows under
 * one springing hover fill), Back to app at the top, then the pages under Personal and Workspace: only those that work where the app is
 * (no This computer for an org Dorks runs in the cloud, nothing that stays on another computer's server). Moving between settings
 * pages replaces the history entry, so Back to app (and the title bar's Back) returns to where the app was.
 */
export function SettingsSidebar() {
  const { isMobile } = useSidebar()
  const hover = useRowHover()
  const router = useRouter()
  const canGoBack = useCanGoBack()
  const access = useSettingsAccess()
  const where = useSettingsWhere()
  const shown = PAGES.filter((p) => pageShows(p, where) && pageAccess(p.remote, access) !== 'hidden')
  return (
    <Sidebar collapsible={isMobile ? 'offcanvas' : 'none'} className={isMobile ? undefined : 'h-full w-full'}>
      <div className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden text-foreground">
        <div data-tauri-drag-region className="h-12 shrink-0" />
        <div ref={hover.containerRef} className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden px-1.5 pb-1.5">
          <FluidHoverHighlight className="z-0 rounded-[6px] bg-foreground/[0.05]" rect={hover.rect} session={hover.session} />
          <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-x-hidden overflow-y-auto overscroll-y-none">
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
            <Group label="Personal" pages={shown.filter((p) => p.group === 'personal')} />
            <Group label="Workspace" pages={shown.filter((p) => p.group === 'workspace')} />
          </div>
        </div>
      </div>
    </Sidebar>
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
