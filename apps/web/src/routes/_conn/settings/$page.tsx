import { useEffect } from 'react'
import { createFileRoute, redirect, useNavigate } from '@tanstack/react-router'
import { useSettings } from '@dorks/client/react'
import { SettingsFormsProvider, SettingsPageLoading, SettingsPageShell } from '../../../components/settings/kit'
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
 * One settings page, laid out by SettingsKit (`SettingsPageShell`): a calm centered 540px column of rounded 12px island cards over
 * the page canvas, under a quiet 20px title.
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
        <SettingsPageShell title={def.title}>{!settings || unavailable ? <SettingsPageLoading /> : def.body(settings)}</SettingsPageShell>
      </div>
    </SettingsFormsProvider>
  )
}
