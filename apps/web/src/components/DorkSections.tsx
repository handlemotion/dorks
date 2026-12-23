import { useContext, useState, useSyncExternalStore } from 'react'
import { CheckIcon, FolderIcon, FolderInputIcon, FolderPlusIcon, PinIcon, PinOffIcon, StarIcon } from '@dorks/ui/icons'
import { useDorksClient } from '@dorks/client/react'
import { toast } from 'sonner'
import { Button } from '@dorks/ui/button'
import { DialogClose, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@dorks/ui/dialog'
import { DropdownMenuItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger } from '@dorks/ui/dropdown-menu'
import { Input } from '@dorks/ui/input'
import { SidebarLayoutContext, type SidebarLayoutApi } from '../lib/sidebarSections'
import { MountedDialog } from './MountedDialog'

// The sidebar's sections (lib/sidebarSections.ts): Pin and Move to at the top of a dork's right-click menu, and the dialog that names
// a new section or renames one.

/** Grey icons beside black labels, as in the rest of a row's menu. */
const ICON_MUTED = '[&_svg]:text-muted-foreground'

/**
 * Make primary (docs/modes.md, "Primary dork"), Pin (or Unpin) and Move to › each section, Dorks, New section…: the first rows of a
 * dork's right-click menu. The primary sits above them all, so it is not pinned or moved.
 */
export function SectionMenuItems({ id, primary }: { id: string; primary?: boolean }) {
  const api = useContext(SidebarLayoutContext)
  const { actions } = useDorksClient()
  if (!api) return null
  if (primary) return null
  const pinned = api.isPinned(id)
  const current = api.layout.placed[id]
  const target = (label: string, section: string | null) => (
    <DropdownMenuItem key={section ?? ''} className={ICON_MUTED} onClick={() => api.move(id, section)}>
      <FolderIcon />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {(current ?? null) === section && <CheckIcon aria-label="Here" className="ms-auto" />}
    </DropdownMenuItem>
  )
  return (
    <>
      <DropdownMenuItem className={ICON_MUTED} onClick={() => void actions.setPrimaryDork(id).catch((e: unknown) => toast.error(e instanceof Error ? e.message : 'Could not make it your primary'))}>
        <StarIcon />
        Make primary
      </DropdownMenuItem>
      <DropdownMenuItem className={ICON_MUTED} onClick={() => api.pin(id, !pinned)}>
        {pinned ? <PinOffIcon /> : <PinIcon />}
        {pinned ? 'Unpin' : 'Pin'}
      </DropdownMenuItem>
      <DropdownMenuSub>
        <DropdownMenuSubTrigger className={ICON_MUTED}>
          <FolderInputIcon />
          Move to
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent className="max-w-64 min-w-44">
          {api.layout.sections.map((s) => target(s.name, s.id))}
          {target('Dorks', null)}
          <DropdownMenuSeparator />
          <DropdownMenuItem className={ICON_MUTED} onClick={() => askSection({ kind: 'new', dork: id })}>
            <FolderPlusIcon />
            New section…
          </DropdownMenuItem>
        </DropdownMenuSubContent>
      </DropdownMenuSub>
      <DropdownMenuSeparator />
    </>
  )
}

type Ask = { kind: 'new'; dork?: string; key: number } | { kind: 'rename'; section: string; name: string; key: number } | undefined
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

/** Opens New section (moving `dork` into it) or Rename section once the menu that asked has closed. */
export const askSection = (next: { kind: 'new'; dork?: string } | { kind: 'rename'; section: string; name: string }) => setTimeout(() => setAsk({ ...next, key: Date.now() }), 0)

/** Where New section and Rename section ask: mounted once by the sidebar, inside its SidebarLayoutContext. */
export function SectionDialogHost({ api }: { api: SidebarLayoutApi }) {
  const current = useSyncExternalStore(subscribe, () => ask)
  if (!current) return null
  return (
    <SectionNameDialog
      key={current.key}
      title={current.kind === 'new' ? 'New section' : 'Rename section'}
      action={current.kind === 'new' ? 'Create' : 'Rename'}
      initial={current.kind === 'rename' ? current.name : ''}
      onClose={() => setAsk(undefined)}
      onSave={(name) => (current.kind === 'new' ? void api.add(name, current.dork) : api.rename(current.section, name))}
    />
  )
}

function SectionNameDialog({ title, action, initial, onSave, onClose }: { title: string; action: string; initial: string; onSave: (name: string) => void; onClose: () => void }) {
  const [name, setName] = useState(initial)
  return (
    <MountedDialog onClose={onClose}>
      <DialogContent>
        <form
          className="contents"
          onSubmit={(e) => {
            e.preventDefault()
            const next = name.trim()
            if (!next) return
            onSave(next)
            onClose()
          }}
        >
          <DialogHeader className="gap-2">
            <DialogTitle className="text-sm font-medium">{title}</DialogTitle>
          </DialogHeader>
          <Input autoFocus aria-label="Section name" placeholder="e.g. GTM Team" value={name} maxLength={60} onFocus={(e) => e.target.select()} onChange={(e) => setName(e.target.value)} />
          <DialogFooter>
            <DialogClose render={<Button variant="outline" size="sm" />}>Cancel</DialogClose>
            <Button type="submit" size="sm" disabled={!name.trim()}>
              {action}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </MountedDialog>
  )
}
