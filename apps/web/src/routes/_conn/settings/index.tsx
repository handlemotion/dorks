import { createFileRoute, redirect } from '@tanstack/react-router'
import { lastSettingsPage } from '../../../components/settings/pageIds'

// /settings opens the page settings showed last (General the first time).
export const Route = createFileRoute('/_conn/settings/')({
  beforeLoad: () => {
    throw redirect({ to: '/settings/$page', params: { page: lastSettingsPage() }, replace: true })
  },
})
