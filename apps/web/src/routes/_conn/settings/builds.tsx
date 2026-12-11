import { createFileRoute, redirect } from '@tanstack/react-router'

/** Builds is an app page again, beside the sidebar's other pages: a settings link opens it there, with its search. */
export const Route = createFileRoute('/_conn/settings/builds')({
  beforeLoad: ({ search }) => {
    throw redirect({ to: '/builds', search: search as never, replace: true })
  },
})
