import { useState, useSyncExternalStore } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useDorksClient, useSettings } from '@dorks/client/react'
import { Button } from '@dorks/ui/button'
import { DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@dorks/ui/dialog'
import { Input } from '@dorks/ui/input'
import { Label } from '@dorks/ui/label'
import { Textarea } from '@dorks/ui/textarea'
import { canCreate } from '../lib/onboarding'
import { usePending } from '../lib/pending'
import { MountedDialog } from './MountedDialog'

// New dork (docs/modes.md, "Dorks"): a name and what it is for, and the dork starts at once. No page, no pickers: the dork chooses its
// own machine, and starts sessions for the work it hands off (docs/crew.md).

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
  const [purpose, setPurpose] = useState('')
  const ready = !!settings && canCreate(settings)
  const canSave = ready && !!purpose.trim() && !pending
  const create = () =>
    run(async () => {
      // A dork is a coordinator (a nerd, docs/crew.md): no repository, and what it is for is the owner's first message to it.
      const { id } = await actions.createDork({ mode: 'nerd', ...(name.trim() ? { title: name.trim() } : {}), message: purpose.trim() })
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
          <DialogHeader className="gap-1">
            <DialogTitle className="text-sm font-medium">New dork</DialogTitle>
            <DialogDescription>It works in the background and messages you when there is something to say.</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="new-dork-name">Name</Label>
            <Input id="new-dork-name" placeholder="e.g. Launch" value={name} maxLength={48} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="new-dork-purpose">What is it for?</Label>
            <Textarea
              id="new-dork-purpose"
              autoFocus
              rows={3}
              placeholder="e.g. Write our launch posts and schedule them for Thursdays"
              value={purpose}
              onChange={(e) => setPurpose(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault()
                  if (canSave) void create()
                }
              }}
            />
          </div>
          {settings && !ready && <p className="text-sm text-muted-foreground">Finish setting up Dorks first: the checklist is on the Dorks page.</p>}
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
