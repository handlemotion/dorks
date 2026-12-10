import { createFileRoute, Outlet } from '@tanstack/react-router'
import { usePhoneThread } from '../phone/context'
import { ConnectionGate } from '../components/ConnectionGate'

// Pathless layout shared by every page that talks to the server, so the client and its live stream mount once and survive
// navigation between /setup, /dorks and /settings. The dev demos live outside it and need no server.
export const Route = createFileRoute('/_conn')({
  component: Connection,
})

function Connection() {
  const phone = usePhoneThread()
  // The iPhone app's build (`--mode phone`) never shows the gate: the check written out here lets the build leave it out.
  return import.meta.env.MODE === 'phone' || phone ? (
    <Outlet />
  ) : (
    <ConnectionGate>
      <Outlet />
    </ConnectionGate>
  )
}
