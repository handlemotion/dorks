import { CatchBoundary } from '@tanstack/react-router'
import { lazy, Suspense } from 'react'
import { useDorkEvents, useDorkState } from '@dorks/client/react'
import { PanelLoader } from '@dorks/ui/dork-loader'
import { OpenArtifact } from '../components/ArtifactCard'
import { ImageCommentsProvider } from '../components/ImageComments'
import { AGENT_NAMES, SessionChat } from '../components/SessionChat'
import { useErrorToast } from '../lib/errorToast'
import { useMarkRead } from '../lib/markRead'
import { screenKind } from '../lib/screenKind'
import { useViewing } from '../lib/viewing'

const PhoneDetailsPanel = lazy(() => import('./PhoneDetailsPanel'))

function PhoneUnavailable({ message }: { message: string }) {
  useErrorToast(message)
  return <p className="mx-auto mt-6 text-sm text-muted-foreground">{message}</p>
}

function PhoneLoading({ error }: { error?: string }) {
  if (error) {
    return (
      <p className="mt-4 px-6 text-sm text-muted-foreground" role="status">
        {error}
      </p>
    )
  }
  return <PanelLoader label="Loading worker" />
}

function PhoneThread({ dorkId }: { dorkId: string }) {
  const { data: dork, seeded, error: dorkError } = useDorkState(dorkId)
  const initialPanel = window.__DORKS_PHONE__?.initialPanel
  if (dork === undefined) return <PhoneLoading error={dorkError?.message} />
  if (dork === null) return <PhoneUnavailable message="That worker could not be found." />
  const previewSession = { id: dorkId, agent: AGENT_NAMES[dork.provider], provider: dork.provider }
  const openArtifact = { dorkId }
  return (
    <ImageCommentsProvider session={previewSession}>
      <OpenArtifact.Provider value={openArtifact}>
        {initialPanel ? (
          <Suspense fallback={<PanelLoader label="Loading" />}>
            <PhoneDetailsPanel dorkId={dorkId} dork={dork} seeded={seeded} />
          </Suspense>
        ) : (
          <PhoneChatBody dorkId={dorkId} dork={dork} />
        )}
      </OpenArtifact.Provider>
    </ImageCommentsProvider>
  )
}

function PhoneChatBody({ dorkId, dork }: { dorkId: string; dork: NonNullable<ReturnType<typeof useDorkState>['data']> }) {
  const { loading } = useDorkEvents(dorkId)
  useMarkRead(dorkId, dork.unread)
  useViewing(dorkId, dork, true)
  return (
    <section className="relative flex min-h-0 min-w-0 flex-1 flex-col" aria-label="thread" data-state={dork.state} data-mode={dork.mode ?? 'code'} data-screen={screenKind(dork)}>
      <SessionChat dork={dork} compact loading={loading} />
    </section>
  )
}

/**
 * Lean phone route for `/dorks?dork=<id>`: skips desktop-only settings/forms/details hooks and lazy-loads
 * ChatDetails only when `initialPanel` is requested (PR sheet, Artifacts, Changes tabs).
 */
export function PhoneDorks({ selected }: { selected?: string }) {
  if (!selected) return null
  return (
    <div className="flex h-full min-h-0 flex-col">
      <CatchBoundary getResetKey={() => selected} errorComponent={() => <PhoneUnavailable message="That worker could not be opened." />}>
        <PhoneThread key={selected} dorkId={selected} />
      </CatchBoundary>
    </div>
  )
}
