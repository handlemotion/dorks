import { useEffect } from 'react'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useAutomations } from '@dorks/client/react'

// Automations became routines, each owned by a dork and kept from its chat (docs/automations.md); the settings page is gone. An old
// link opens the routine's dork, where its Details list its routines, or the dorks home when it names none or the routine is gone.

export const Route = createFileRoute('/_conn/settings/automations')({
  validateSearch: (s: Record<string, unknown>): { automation?: string } => (typeof s.automation === 'string' ? { automation: s.automation } : {}),
  component: ToTheDork,
})

function ToTheDork() {
  const { automation } = Route.useSearch()
  const all = useAutomations()
  const navigate = useNavigate()
  const dork = automation ? all?.find((a) => a.id === automation)?.dorkId : undefined
  const ready = !automation || all !== undefined
  useEffect(() => {
    if (ready) void navigate({ to: '/dorks', search: dork ? { dork } : {}, replace: true })
  }, [ready, dork, navigate])
  return null
}
