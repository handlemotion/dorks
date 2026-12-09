import { createFileRoute, redirect } from '@tanstack/react-router'

/** Plugins moved into Settings: an old link opens it there, with its search. */
export const Route = createFileRoute('/_conn/_app/plugins')({
  beforeLoad: ({ search }) => {
    throw redirect({ to: '/settings/plugins', search: search as never, replace: true })
  },
})
