import { CheckIcon } from '@dorks/ui/icons'
import { setupNeedOf, type Block, type SetupNeed } from '@dorks/shared'
import { errorMessage, useDorksClient, useOptionalDorksClient, useSettings } from '@dorks/client/react'
import { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@dorks/ui/button'
import { authorizeGithub, useCloudGithub } from '../lib/githubApp'
import type { Settings } from '@dorks/client'
import { SetupRows } from './SetupStatus'

// Boat and GitHub by card (docs/onboarding.md): first run never asks for them. When a dork's `dork_create` is refused because the
// workspace lacks one (the Worker tags the refusal, packages/shared setupNeed.ts), its thread shows this card where the worker card
// would be: what is missing, and the setup checklist's own row to connect it. Once it is connected the card says so.

type ToolBlock = Extract<Block, { kind: 'tool' }>

const COPY: Record<SetupNeed, { title: string; steps: string[]; done: (s: Settings) => boolean }> = {
  github: {
    title: 'Connect GitHub',
    steps: ['github'],
    done: (s) => s.github.configured,
  },
  boat: {
    title: 'Connect Boat',
    steps: ['boat', 'snapshot'],
    done: (s) => s.boatKey && !!s.baseSnapshotId,
  },
}

/** The setup a failed `dork_create` waits on, when the Worker said so. */
export const setupCardNeed = (block: ToolBlock): SetupNeed | undefined => (block.status === 'error' && /(^|__)dork_create$/.test(block.name) ? setupNeedOf(block.preview) : undefined)

/** Outside <DorksProvider> (the design demo) the card shows its copy without the live rows. */
export function SetupCard({ need }: { need: SetupNeed }) {
  return useOptionalDorksClient() ? <LiveSetupCard need={need} /> : <SetupCardView need={need} />
}

function LiveSetupCard({ need }: { need: SetupNeed }) {
  const github = useCloudGithub()
  // The App can be installed while this member has not authorized their own account (engine.ts memberLogin): the worker is still
  // refused, so the card asks for that, with Settings' own Authorize flow, instead of reading the installation as enough.
  const authorize = need === 'github' && github?.connection?.configured && github.connection.memberAccount === null
  return <SetupCardView need={need} settings={useSettings()} authorize={!!authorize} />
}

function AuthorizeRow() {
  const { actions } = useDorksClient()
  const [pending, setPending] = useState(false)
  return (
    <p className="flex h-9 items-center justify-between gap-2 text-sm">
      Your GitHub account
      <Button
        size="sm"
        disabled={pending}
        onClick={() => {
          setPending(true)
          authorizeGithub(actions)
            .catch((e: unknown) => toast.error('Could not authorize GitHub', { description: errorMessage(e) }))
            .finally(() => setPending(false))
        }}
      >
        Authorize
      </Button>
    </p>
  )
}

function SetupCardView({ need, settings, authorize = false }: { need: SetupNeed; settings?: Settings; authorize?: boolean }) {
  const copy = COPY[need]
  const done = !!settings && copy.done(settings) && !authorize
  return (
    <div
      role="group"
      aria-label={copy.title}
      data-testid="setup-card"
      data-status={done ? 'done' : 'open'}
      className="flex w-80 max-w-[80%] min-w-0 flex-col rounded-[12px] border border-border bg-background px-3.5 pt-2.5 pb-1.5"
    >
      <p className="text-sm font-medium">{copy.title}</p>
      {done ? (
        <p className="flex h-9 items-center gap-1.5 text-sm">
          <CheckIcon aria-hidden className="size-3.5 text-brand" />
          Connected. Ask your dork to go ahead.
        </p>
      ) : authorize ? (
        <AuthorizeRow />
      ) : (
        settings && (
          <div className="mt-1.5">
            <SetupRows settings={settings} only={copy.steps} />
          </div>
        )
      )}
    </div>
  )
}
