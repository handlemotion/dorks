import type { ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { CheckIcon, LoaderCircleIcon } from 'lucide-react'
import { useDorksClient, useSnapshot } from '@dorks/client/react'
import type { BoatSignIn, Settings, SnapshotStatus } from '@dorks/client'
import { Button } from '@dorks/ui/button'
import { openExternal } from '../lib/desktop'
import { connectGithub, useCloudGithub, type CloudGithub } from '../lib/githubApp'
import { stepDone } from '../lib/onboarding'
import { usePending } from '../lib/pending'
import { StepProgress } from './StepProgress'

type StepState = 'done' | 'running' | 'todo' | 'failed'

interface Step {
  id: string
  title: string
  state: StepState
  /** Under the title, only for what the owner must read: what went wrong, or a code to type. Never an explanation. */
  detail?: string
  /** On the far right: the step's one button, or where a running step is. */
  trailing?: ReactNode
}

/**
 * "Set up Dorks", under the new-session composer: the whole first run. Every step between the owner and a working session, one
 * line each (a dot, the title, at most one button on the far right), checked off as it lands, with the Boat snapshot build shown in
 * its row. Agent sign-ins are in Connections and Boat is in Machine; GitHub is the Dorks Agents app, installed from here. It also appears, with everything else checked, while a newer app
 * rebuilds an existing snapshot. Renders nothing once every step is done and no build is running.
 */
export function SetupStatus({ settings, only, title = 'Set up Dorks' }: { settings: Settings; only?: readonly string[]; title?: string }) {
  const snap = useSnapshot()
  const all = useSteps(settings, snap)
  // `only`: the steps one thing waits on (starting a dork waits on its brain's, never GitHub's), with the rest left out.
  const steps = only ? all?.filter((s) => only.includes(s.id)) : all
  if (!steps?.some((s) => s.state !== 'done')) return null
  const done = steps.filter((s) => s.state === 'done').length

  return (
    <section aria-label={title} data-testid="setup-checklist" className="flex flex-col gap-2 text-sm">
      <header className="flex h-7 items-center gap-3 px-3">
        <h3 className="flex-1">{title}</h3>
        <span className="text-xs tabular-nums text-muted-foreground">
          {done} of {steps.length}
        </span>
        <div className="w-15">
          <StepProgress step={done} of={steps.length} label="Setup progress" tone="brand" />
        </div>
      </header>
      <StepRows steps={steps} className="rounded-(--control-radius) border border-border py-1" />
    </section>
  )
}

function StepRows({ steps, className = '' }: { steps: Step[]; className?: string }) {
  return (
    <ol className={`flex flex-col ${className}`}>
      {steps.map((step) => (
        <li key={step.id} data-state={step.state} className="flex min-h-11 items-center gap-3 px-3 py-1.5">
          <StepMark state={step.state} />
          <div className="flex min-w-0 flex-1 flex-col">
            <span className={step.state === 'done' ? 'text-muted-foreground' : undefined}>{step.title}</span>
            {step.detail && <span className={`text-xs ${step.state === 'failed' ? 'text-destructive' : 'text-muted-foreground'}`}>{withCode(step.detail)}</span>}
          </div>
          {step.trailing && <div className="flex shrink-0 items-center">{step.trailing}</div>}
        </li>
      ))}
    </ol>
  )
}

/**
 * Only the rows of `only`, with no header or frame, for a card that asks for one thing (SetupCard: Boat or GitHub when a worker first
 * needs it). Null once they are all done.
 */
export function SetupRows({ settings, only }: { settings: Settings; only: readonly string[] }) {
  const snap = useSnapshot()
  const steps = useSteps(settings, snap)?.filter((s) => only.includes(s.id))
  if (!steps?.some((s) => s.state !== 'done')) return null
  return <StepRows steps={steps} className="-mx-3" />
}

/** Shows `backticked` commands (in the server's messages too) as code. */
const withCode = (text: string) =>
  text.split(/`([^`]+)`/).map((part, i) =>
    i % 2 ? (
      <code key={i} className="font-mono">
        {part}
      </code>
    ) : (
      part
    ),
  )

function StepMark({ state }: { state: StepState }) {
  if (state === 'done')
    return (
      <span aria-label="Done" className="grid size-3.5 shrink-0 place-items-center rounded-full bg-brand text-brand-foreground">
        <CheckIcon className="size-2" strokeWidth={3.5} />
      </span>
    )
  if (state === 'running') return <LoaderCircleIcon aria-label="In progress" className="size-3.5 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none" />
  return <span aria-label={state === 'failed' ? 'Failed' : 'To do'} className={`size-3.5 shrink-0 rounded-full border ${state === 'failed' ? 'border-destructive' : 'border-input bg-muted'}`} />
}

const SettingsLink = ({ page, hash, children }: { page: string; hash?: string; children: ReactNode }) => (
  <Button size="sm" variant="outline" render={<Link to="/settings/$page" params={{ page }} hash={hash} />} nativeButton={false}>
    {children}
  </Button>
)

/** The steps, or null when there is nothing to show. */
function useSteps(settings: Settings, snap: SnapshotStatus | undefined): Step[] | null {
  const { actions } = useDorksClient()
  const build = usePending()
  const cloudGithub = useCloudGithub()
  const d = stepDone(settings)
  const snapBusy = snap?.state === 'building' || snap?.state === 'failed'
  if (d.boat && d.snapshot && !snapBusy && d.agents && d.github) return null

  const buildButton = (label: string) => (
    <Button size="sm" variant="outline" disabled={build.pending || !snap?.canBuild} onClick={() => void build.run(async () => void (await actions.buildSnapshot()))}>
      {build.pending ? 'Starting…' : label}
    </Button>
  )
  const snapshot = snapshotStep(snap, d.boat, d.snapshot, buildButton)

  const agents: Step = d.agents
    ? { id: 'agents', title: 'Connect an agent', state: 'done' }
    : {
        id: 'agents',
        title: 'Connect an agent',
        state: 'todo',
        trailing: <SettingsLink page="connections">Connect</SettingsLink>,
      }
  const github: Step = d.github ? { id: 'github', title: 'Connect GitHub', state: 'done' } : cloudGithub ? cloudGithubStep(cloudGithub) : { id: 'github', title: 'Connect GitHub', state: 'todo' }
  return [d.boat ? { id: 'boat', title: 'Connect Boat', state: 'done' } : boatStep(settings.boatSignIn), agents, github, snapshot]
}

/** Boat: Sign in opens Boat's browser sign-in and the row waits for it; without Boat's sign-in on this server, a key in Settings. */
function boatStep(signIn: BoatSignIn | null | undefined): Step {
  const step = { id: 'boat', title: 'Connect Boat' }
  switch (signIn?.state) {
    case 'checking':
    case 'connecting':
      return { ...step, state: 'running' }
    case 'signing_in':
      return { ...step, state: 'running', detail: signIn.userCode ? `Code \`${signIn.userCode}\`` : undefined, trailing: signIn.url ? <OpenLink url={signIn.url} /> : undefined }
    case 'signed_out':
      return { ...step, state: 'todo', trailing: <BoatSignInButton label="Sign in" /> }
    case 'failed':
      return { ...step, state: 'failed', detail: signIn.error, trailing: <BoatSignInButton label="Try again" /> }
    default:
      return {
        ...step,
        state: 'todo',
        trailing: <SettingsLink page="machine">Connect</SettingsLink>,
      }
  }
}

function BoatSignInButton({ label }: { label: string }) {
  const { actions } = useDorksClient()
  const { run, pending } = usePending()
  return (
    <div className="flex shrink-0 items-center gap-2">
      <Button
        size="sm"
        variant="outline"
        disabled={pending}
        onClick={() =>
          void run(async () => {
            const state = await actions.signInBoat()
            if (state?.state === 'signing_in' && state.url) openExternal(state.url)
          })
        }
      >
        {pending ? 'Opening…' : label}
      </Button>
    </div>
  )
}

/** The browser sign-in again, for a tab that was closed or never opened. */
const OpenLink = ({ url }: { url: string }) => (
  <Button size="sm" variant="outline" onClick={() => openExternal(url)}>
    Open again
  </Button>
)

/**
 * A cloud org's GitHub is the Dorks Agents app: an owner or admin installs it from here (GitHub's round trip comes back to the app,
 * which reads the connection again); a member asks one of them.
 */
function cloudGithubStep(github: CloudGithub): Step {
  const step = { id: 'github', title: 'Connect GitHub', state: 'todo' as const }
  if (github.connection && !github.connection.configured) return { ...step, trailing: <Aside>Not available here</Aside> }
  if (!github.admin) return { ...step, trailing: <Aside>Ask an admin</Aside> }
  return { ...step, trailing: <CloudGithubButton /> }
}

function CloudGithubButton() {
  const { actions } = useDorksClient()
  const { run, pending } = usePending()
  return (
    <div className="flex shrink-0 items-center gap-2">
      <Button size="sm" variant="outline" disabled={pending} onClick={() => void run(() => connectGithub(actions, 'new'))}>
        {pending ? 'Opening…' : 'Connect'}
      </Button>
    </div>
  )
}

/** In place of a button, for a step the owner cannot do from here. */
const Aside = ({ children }: { children: ReactNode }) => <span className="text-xs text-muted-foreground">{children}</span>

/** Boat's base snapshot: built in the background once the key is saved, and again when a newer app needs a newer one. */
function snapshotStep(snap: SnapshotStatus | undefined, boat: boolean, have: boolean, buildButton: (label: string) => ReactNode): Step {
  if (snap?.state === 'building') {
    return {
      id: 'snapshot',
      title: have ? 'Updating Boat' : 'Preparing Boat',
      state: 'running',
      trailing: (
        <span className="truncate text-xs tabular-nums text-muted-foreground">
          {snap.message ?? 'Starting'} · {snap.stepIndex + 1} of {snap.stepCount}
        </span>
      ),
    }
  }
  if (snap?.state === 'failed') {
    const error = snap.error ?? 'The build failed'
    return {
      id: 'snapshot',
      title: have ? 'Updating Boat failed' : 'Preparing Boat failed',
      state: 'failed',
      detail: error,
      trailing: buildButton('Retry'),
    }
  }
  if (have) return { id: 'snapshot', title: 'Prepare Boat', state: 'done' }
  if (!boat) return { id: 'snapshot', title: 'Prepare Boat', state: 'todo' }
  return { id: 'snapshot', title: 'Prepare Boat', state: 'todo', detail: snap?.cannotBuildReason ?? undefined, trailing: buildButton('Prepare') }
}
