import { createFileRoute, redirect } from '@tanstack/react-router'

/** Plugins is an app page again, beside the sidebar's other pages: a settings link opens it there, with its search. */
export const Route = createFileRoute('/_conn/settings/plugins')({
  beforeLoad: ({ search }) => {
    throw redirect({ to: '/plugins', search: search as never, replace: true })
  },
})
