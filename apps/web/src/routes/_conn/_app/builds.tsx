import { createFileRoute, redirect } from '@tanstack/react-router'

/** Builds moved into Settings: an old link opens it there, with its search. */
export const Route = createFileRoute('/_conn/_app/builds')({
  beforeLoad: ({ search }) => {
    throw redirect({ to: '/settings/builds', search: search as never, replace: true })
  },
})
