import { createFileRoute, redirect } from '@tanstack/react-router'

/** Automations became routines in each dork's Details (docs/automations.md): an old link opens there, by way of the settings redirect. */
export const Route = createFileRoute('/_conn/_app/automations')({
  beforeLoad: ({ search }) => {
    throw redirect({ to: '/settings/automations', search: search as never, replace: true })
  },
})
