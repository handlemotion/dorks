import { createFileRoute, Outlet, useRouter, useRouterState } from '@tanstack/react-router'
import { ArrowLeftIcon } from '@dorks/ui/icons'
import { Button } from '@dorks/ui/button'
import { useEffect } from 'react'
import { AppFrame } from '../../components/AppFrame'
import { ChatDialogsHost } from '../../components/ChatActions'
import { NewDorkDialogHost } from '../../components/NewDorkDialog'
import { usePhoneThread } from '../../phone/context'
import { setWindowMode } from '../../lib/desktop'
import { FinishGithubAuthorization } from '../../lib/githubApp'

// Pathless layout for the pages that show the sidebar (/dorks, /settings); the connection gate's sign-in is a focused page without it.
export const Route = createFileRoute('/_conn/_app')({ component: AppLayout })

function AppLayout() {
  // The desktop window shows its traffic lights only in the app, never during onboarding.
  const phone = usePhoneThread()
  useEffect(() => {
    if (!phone) setWindowMode('app')
  }, [phone])
  return (
    <>
      {/* The iPhone app's build (`--mode phone`) never shows the frame: the check written out here lets the build leave it out. */}
      {import.meta.env.MODE === 'phone' || phone ? <PhonePage /> : <AppFrame />}
      <ChatDialogsHost />
      <NewDorkDialogHost />
      <FinishGithubAuthorization />
    </>
  )
}

function PhonePage() {
  const router = useRouter()
  const chat = useRouterState({ select: (state) => state.location.pathname === '/dorks' })
  return (
    <main className="flex h-full min-h-0 flex-col overflow-hidden bg-background">
      {chat ? (
        <Outlet />
      ) : (
        <>
          <div className="shrink-0 px-4 py-1">
            <Button size="sm" variant="ghost" onClick={() => router.history.back()}>
              <ArrowLeftIcon /> Back to chat
            </Button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            <Outlet />
          </div>
        </>
      )}
    </main>
  )
}
