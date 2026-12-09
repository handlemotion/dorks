import { createFileRoute, redirect } from '@tanstack/react-router'

/** Automations moved into Settings: an old link opens it there, with its search. */
export const Route = createFileRoute('/_conn/_app/automations')({
  beforeLoad: ({ search }) => {
    throw redirect({ to: '/settings/automations', search: search as never, replace: true })
  },
})
