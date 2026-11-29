import { useEffect } from 'react'
import { createFileRoute, redirect, useNavigate } from '@tanstack/react-router'
import { useSettings } from '@dorks/client/react'
import { PageHeader } from '../../../components/PageHeader'
import { pageAccess, ReadOnly, useSettingsAccess } from '../../../components/settings/access'
import { SettingsFormsProvider, SettingsPageSkeleton, SettingsSaveBar } from '../../../components/settings/kit'
import { findSettingsPage, isSettingsPage, lastSettingsPage, pageShows, rememberSettingsPage, resolveSettingsPage, useSettingsWhere } from '../../../components/settings/pages'

export const Route = createFileRoute('/_conn/settings/$page')({
  beforeLoad: ({ params }) => {
    // An old page's link (`/settings/boat`, the phone's `/settings/phone`) opens the page it moved into.
    if (!isSettingsPage(params.page)) throw redirect({ to: '/settings/$page', params: { page: resolveSettingsPage(params.page) ?? lastSettingsPage() }, replace: true })
    rememberSettingsPage(params.page)
  },
  component: SettingsPage,
})

/**
 * One settings page: the 48px header with its title and, while something is unsaved, Save and Discard in it; then its sections in the
 * 768px column Builds and Automations use. Until the settings load the column shows the page's skeleton, never a "Loading…" line.
 */
function SettingsPage() {
  const { page } = Route.useParams()
  const settings = useSettings()
  const def = findSettingsPage(isSettingsPage(page) ? page : 'general')
  const where = useSettingsWhere()
  // On another server (Dorks Cloud), what this page may do there: everything, look only, or nothing (access.tsx).
  const access = useSettingsAccess()
  const mode = pageAccess(def.remote, access)
  const unavailable = mode === 'hidden' || !pageShows(def, where)
  const navigate = useNavigate()
  useEffect(() => {
    // A page that cannot work here (This computer in an org Dorks runs in the cloud) is not listed; one opened anyway goes to General.
    if (unavailable) void navigate({ to: '/settings/$page', params: { page: 'general' }, replace: true })
  }, [unavailable, navigate])
  return (
    // Keyed by page so a page's unsaved inputs start from the stored values each time it opens.
    <SettingsFormsProvider key={def.id}>
      <div className="flex h-full min-h-0 flex-col">
        <PageHeader title={def.title} actions={<SettingsSaveBar />} />
        <div className="app-main min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-3xl px-4 pt-8 pb-16 sm:px-6">
            {!settings || unavailable ? (
              <SettingsPageSkeleton />
            ) : mode === 'view' && access.remote ? (
              <ReadOnly server={access.remote} admin={access.admin}>
                {def.body(settings)}
              </ReadOnly>
            ) : (
              def.body(settings)
            )}
          </div>
        </div>
      </div>
    </SettingsFormsProvider>
  )
}
