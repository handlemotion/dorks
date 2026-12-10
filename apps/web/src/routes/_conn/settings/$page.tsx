import { useEffect } from 'react'
import { createFileRoute, redirect, useNavigate } from '@tanstack/react-router'
import { useSettings } from '@dorks/client/react'
import { RailPage } from '../../../components/PageRail'
import { SettingsFormsProvider, SettingsPageSkeleton } from '../../../components/settings/kit'
import { findSettingsPage, pageShows, useSettingsWhere } from '../../../components/settings/pages'
import { isSettingsPage, lastSettingsPage, rememberSettingsPage, resolveSettingsPage } from '../../../components/settings/pageIds'

export const Route = createFileRoute('/_conn/settings/$page')({
  beforeLoad: ({ params }) => {
    // An old page's link (`/settings/boat`, the phone's `/settings/phone`) opens the page it moved into.
    if (!isSettingsPage(params.page)) throw redirect({ to: '/settings/$page', params: { page: resolveSettingsPage(params.page) ?? lastSettingsPage() }, replace: true })
    rememberSettingsPage(params.page)
  },
  component: SettingsPage,
})

/**
 * One settings page, laid out like Builds and Automations (RailPage): no header bar, the 24px page title at the top of the 768px column,
 * then its sections. While something is unsaved, Save and Discard sit in a toast at the bottom right. Until the settings load the column
 * shows the page's skeleton, never a "Loading…" line.
 */
function SettingsPage() {
  const { page } = Route.useParams()
  const settings = useSettings()
  const def = findSettingsPage(isSettingsPage(page) ? page : 'general')
  const where = useSettingsWhere()
  const unavailable = !pageShows(def, where)
  const navigate = useNavigate()
  useEffect(() => {
    // A page that cannot work here (Verification without a hosted organization) is not listed; one opened anyway goes to General.
    if (unavailable) void navigate({ to: '/settings/$page', params: { page: 'general' }, replace: true })
  }, [unavailable, navigate])
  return (
    // Keyed by page so a page's unsaved inputs start from the stored values each time it opens.
    <SettingsFormsProvider key={def.id}>
      <div className="flex h-full min-h-0 flex-col">
        <RailPage title={def.title}>{!settings || unavailable ? <SettingsPageSkeleton /> : def.body(settings)}</RailPage>
      </div>
    </SettingsFormsProvider>
  )
}
