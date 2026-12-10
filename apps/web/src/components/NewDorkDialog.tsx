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
import { canCreate } from '../lib/onboarding'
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

function NewDorkDialog({ onCreated, onClose }: { onCreated?: (id: string) => void; onClose: () => void }) {
  const { actions } = useDorksClient()
  const settings = useSettings()
  const navigate = useNavigate()
  const { run, pending } = usePending()
  const [name, setName] = useState('')
  const dorks = useDorks(false)
  // The first face is a colour few of your dorks wear, so it waits for the list; the dice keep to that and always change the colour too.
  const [faceSeed, setFaceSeed] = useState<string>()
  useEffect(() => {
    if (dorks && !faceSeed) setFaceSeed(pickFaceSeed(dorks))
  }, [dorks, faceSeed])
  const [brain, setBrain] = useState<'claude' | 'pi'>('claude')
  const pi = brain === 'pi' && !!settings?.piAvailable
  const ready = !!settings && (pi ? settings.claudeToken : canCreate(settings))
  const canSave = ready && !!faceSeed && !!name.trim() && !pending
  const create = () =>
    run(async () => {
      // A dork is a coordinator (a nerd, docs/crew.md): no repository. The face it previewed is the one it keeps.
      const { id } = await actions.createDork({ mode: 'nerd', title: name.trim(), message: FIRST_MESSAGE, faceSeed, ...(pi ? { provider: 'pi' as const } : {}) })
      onCreated?.(id)
      onClose()
      void navigate({ to: '/dorks', search: { dork: id } })
    })
  return (
    <MountedDialog onClose={onClose}>
      <DialogContent>
        <form
          className="contents"
          onSubmit={(e) => {
            e.preventDefault()
            if (canSave) void create()
          }}
        >
          <DialogHeader className="gap-1.5">
            <DialogTitle className="text-sm font-medium">New dork</DialogTitle>
            <DialogDescription>Name it and pick a face, then tell it what to look after. It works in the background and messages you when there is something to say.</DialogDescription>
          </DialogHeader>
          <div data-slot="dialog-body" className="flex flex-col gap-4">
            <div className="flex items-end gap-4">
              <div className="flex shrink-0 items-center gap-2">
                <span data-testid="new-dork-face" data-face-seed={faceSeed} className="flex size-[72px] items-center justify-center">
                  {faceSeed && <DorkFace state="awake" seed={faceSeed} size={72} />}
                </span>
                <Tip label="Another face">
                  <Button
                    type="button"
                    variant="outline"
                    size="icon-sm"
                    aria-label="Another face"
                    onClick={() => setFaceSeed((cur) => pickFaceSeed(dorks ?? [], cur === undefined ? undefined : facePalette(cur)))}
                  >
                    <DicesIcon />
                  </Button>
                </Tip>
              </div>
              <Field className="min-w-0 flex-1 gap-2">
                <FieldLabel htmlFor="new-dork-name">Name</FieldLabel>
                <Input id="new-dork-name" autoFocus placeholder="e.g. Launch" value={name} maxLength={48} onChange={(e) => setName(e.target.value)} />
              </Field>
            </div>
            {settings?.piAvailable && (
              <Field className="gap-2">
                <FieldLabel id="new-dork-brain">Brain</FieldLabel>
                <Tabs value={brain} onValueChange={(v) => setBrain(v as 'claude' | 'pi')}>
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
                {pi && <p className="text-sm text-muted-foreground">Thinks in the cloud without a box and hands code work to workers.</p>}
              </Field>
            )}
            {settings && !ready && (
              <p className="text-sm text-muted-foreground">
                {pi ? 'Connect Claude Code in Settings first: Pi runs on your Claude subscription.' : 'Finish setting up Dorks first: the checklist is on the Dorks page.'}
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
