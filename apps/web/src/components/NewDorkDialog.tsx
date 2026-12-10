import { useEffect, useState, useSyncExternalStore } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useDorks, useDorksClient, useSettings } from '@dorks/client/react'
import { DicesIcon } from 'lucide-react'
import { Button } from '@dorks/ui/button'
import { DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@dorks/ui/dialog'
import { Field, FieldLabel } from '@dorks/ui/field'
import { Input } from '@dorks/ui/input'
import { Tabs, TabsList, TabsTrigger } from '@dorks/ui/tabs'
import { ProviderIcon } from './ChatComposer'
import { DorkFace, facePalette } from './DorkFace'
import { pickFaceSeed } from '../lib/faceSeed'
import { canStartDork, dorkSetupSteps } from '../lib/onboarding'
import { SetupStatus } from './SetupStatus'
import { usePending } from '../lib/pending'
import { MountedDialog } from './MountedDialog'
import { Tip } from './Tip'

// New dork (docs/modes.md, "Dorks"): a name and a face, and the dork starts at once. No page, no pickers: the dork chooses its own
// machine, and starts workers for the work it hands off (docs/crew.md). What it is for is the first thing the owner tells it.
// Where the server offers Pi (Settings.piAvailable), its brain can be Pi instead of Claude Code: it thinks in the cloud with no box
// (docs/research/pi.md) and needs only the Claude subscription.

/** Its first message: it says hello and asks what it is for, so the owner's answer is the first thing it is told. */
const FIRST_MESSAGE = 'Introduce yourself in one short line, then ask me what you should look after.'

type Ask = { key: number; onCreated?: (id: string) => void } | undefined
let ask: Ask
const listeners = new Set<() => void>()
const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => void listeners.delete(l)
}
const setAsk = (next: Ask) => {
  ask = next
  for (const l of listeners) l()
}

/** Opens New dork, once the menu that asked (if any) has closed. `onCreated` gets the new dork's id, before its chat opens. */
export const openNewDork = (opts: { onCreated?: (id: string) => void } = {}) => setTimeout(() => setAsk({ key: Date.now(), ...opts }), 0)

/** Where New dork asks: mounted once by the app's layout. */
export function NewDorkDialogHost() {
  const current = useSyncExternalStore(subscribe, () => ask)
  if (!current) return null
  return <NewDorkDialog key={current.key} onCreated={current.onCreated} onClose={() => setAsk(undefined)} />
}

type Brain = 'claude' | 'pi'

/**
 * A new dork as it is being named: its face (first one a colour few of your dorks wear; the dice keep to that and always change the
 * colour too), its name, its brain where Pi is offered, and whether it can start. New dork and first run's Meet your dork share it.
 */
function useDorkDraft({ onCreated, defaultBrain = 'claude' }: { onCreated?: (id: string) => void; defaultBrain?: Brain }) {
  const { actions } = useDorksClient()
  const settings = useSettings()
  const navigate = useNavigate()
  const { run, pending } = usePending()
  const [name, setName] = useState('')
  const dorks = useDorks(false)
  const [faceSeed, setFaceSeed] = useState<string>()
  useEffect(() => {
    if (dorks && !faceSeed) setFaceSeed(pickFaceSeed(dorks))
  }, [dorks, faceSeed])
  const [brain, setBrain] = useState<Brain>(defaultBrain)
  const pi = brain === 'pi' && !!settings?.piAvailable
  const ready = !!settings && canStartDork(settings, pi ? 'pi' : 'claude')
  const canSave = ready && !!faceSeed && !!name.trim() && !pending
  return {
    settings,
    name,
    setName,
    faceSeed,
    reroll: () => setFaceSeed((cur) => pickFaceSeed(dorks ?? [], cur === undefined ? undefined : facePalette(cur))),
    brain,
    setBrain,
    pi,
    ready,
    canSave,
    pending,
    create: () =>
      run(async () => {
        // A dork works in no repository (`mode: 'nerd'`, docs/crew.md). The face it previewed is the one it keeps.
        const { id } = await actions.createDork({ mode: 'nerd', title: name.trim(), message: FIRST_MESSAGE, faceSeed, ...(pi ? { provider: 'pi' as const } : {}) })
        onCreated?.(id)
        void navigate({ to: '/dorks', search: { dork: id } })
      }),
  }
}
type DorkDraft = ReturnType<typeof useDorkDraft>

/** The face it will have and the dice that re-roll it. */
function FacePicker({ draft, size }: { draft: DorkDraft; size: number }) {
  return (
    <div className="flex shrink-0 items-center gap-2">
      <span data-testid="new-dork-face" data-face-seed={draft.faceSeed} className="flex items-center justify-center" style={{ width: size, height: size }}>
        {draft.faceSeed && <DorkFace state="awake" seed={draft.faceSeed} size={size} />}
      </span>
      <Tip label="Another face">
        <Button type="button" variant="outline" size="icon-sm" aria-label="Another face" onClick={draft.reroll}>
          <DicesIcon />
        </Button>
      </Tip>
    </div>
  )
}

/** Claude Code or Pi, where the server offers Pi. */
function BrainField({ draft }: { draft: DorkDraft }) {
  if (!draft.settings?.piAvailable) return null
  return (
    <Field className="gap-2">
      <FieldLabel id="new-dork-brain">Brain</FieldLabel>
      <Tabs value={draft.brain} onValueChange={(v) => draft.setBrain(v as Brain)}>
        <TabsList aria-labelledby="new-dork-brain" data-testid="new-dork-brain">
          <TabsTrigger value="claude">
            <ProviderIcon provider="claude" />
            Claude Code
          </TabsTrigger>
          <TabsTrigger value="pi">
            <ProviderIcon provider="pi" />
            Pi
          </TabsTrigger>
        </TabsList>
      </Tabs>
      {draft.pi && <p className="text-sm text-muted-foreground">Thinks in the cloud without a box and hands code work to workers.</p>}
    </Field>
  )
}

function NewDorkDialog({ onCreated, onClose }: { onCreated?: (id: string) => void; onClose: () => void }) {
  const draft = useDorkDraft({
    onCreated: (id) => {
      onCreated?.(id)
      onClose()
    },
  })
  const { settings, ready, pi, canSave, pending } = draft
  return (
    <MountedDialog onClose={onClose}>
      <DialogContent>
        <form
          className="contents"
          onSubmit={(e) => {
            e.preventDefault()
            if (canSave) void draft.create()
          }}
        >
          <DialogHeader className="gap-1.5">
            <DialogTitle className="text-sm font-medium">New dork</DialogTitle>
            <DialogDescription>Name it and pick a face, then tell it what to look after. It works in the background and messages you when there is something to say.</DialogDescription>
          </DialogHeader>
          <div data-slot="dialog-body" className="flex flex-col gap-4">
            <div className="flex items-end gap-4">
              <FacePicker draft={draft} size={72} />
              <Field className="min-w-0 flex-1 gap-2">
                <FieldLabel htmlFor="new-dork-name">Name</FieldLabel>
                <Input id="new-dork-name" autoFocus placeholder="e.g. Launch" value={draft.name} maxLength={48} onChange={(e) => draft.setName(e.target.value)} />
              </Field>
            </div>
            <BrainField draft={draft} />
            {settings && !ready && (
              <p className="text-sm text-muted-foreground">
                {pi ? 'Connect Claude Code in Settings first: Pi runs on your Claude subscription.' : 'Finish setting up Dorks first: the checklist is on the home page.'}
              </p>
            )}
          </div>
          <DialogFooter>
            <DialogClose render={<Button variant="outline" size="sm" />}>Cancel</DialogClose>
            <Button type="submit" size="sm" disabled={!canSave}>
              {pending ? 'Creating…' : 'Create'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </MountedDialog>
  )
}

/**
 * First run (docs/onboarding.md): home with no dork yet. One centred card names and faces the member's primary dork, connects its
 * brain's model sign-in when it is missing, and starts it; the dork then introduces itself. Boat and GitHub are not asked for here
 * unless the brain needs a box: the dork asks for them by card when a worker first needs them. Pi is the first brain where offered.
 */
export function MeetYourDork() {
  const settings = useSettings()
  const draft = useDorkDraft({ defaultBrain: settings?.piAvailable ? 'pi' : 'claude' })
  const brain = draft.pi ? 'pi' : 'claude'
  const name = draft.name.trim()
  return (
    <form
      data-testid="meet-your-dork"
      className="mx-auto flex w-full max-w-[400px] flex-col items-center gap-6 text-center"
      onSubmit={(e) => {
        e.preventDefault()
        if (draft.canSave) void draft.create()
      }}
    >
      <div className="flex flex-col items-center gap-4">
        <span data-testid="new-dork-face" data-face-seed={draft.faceSeed} className="flex size-24 items-center justify-center">
          {draft.faceSeed && <DorkFace state="awake" seed={draft.faceSeed} size={96} />}
        </span>
        <div className="flex flex-col gap-1.5">
          <h2 className="text-2xl font-semibold tracking-tight text-balance">{name ? `Meet ${name}` : 'Meet your dork'}</h2>
          <p className="text-sm text-balance text-muted-foreground">Your dork answers, looks things up and gets code shipped by workers. Give it a name and a face.</p>
        </div>
      </div>
      <div className="flex w-full flex-col gap-3 text-left">
        <div className="flex items-center gap-2">
          <Input
            id="new-dork-name"
            aria-label="Name"
            autoFocus
            placeholder="Name it, e.g. Ada"
            value={draft.name}
            maxLength={48}
            onChange={(e) => draft.setName(e.target.value)}
            className="h-9 flex-1"
          />
          <Tip label="Another face">
            <Button type="button" variant="outline" size="icon" aria-label="Another face" onClick={draft.reroll}>
              <DicesIcon />
            </Button>
          </Tip>
        </div>
        <BrainField draft={draft} />
        <Button type="submit" className="h-9 w-full" disabled={!draft.canSave}>
          {draft.pending ? 'Starting…' : name ? `Start ${name}` : 'Start your dork'}
        </Button>
      </div>
      {settings && !draft.ready && (
        <div className="w-full text-left">
          <SetupStatus settings={settings} only={dorkSetupSteps(settings, brain)} title={draft.pi ? 'Connect its brain' : 'Before it can start'} />
        </div>
      )}
    </form>
  )
}
