import { MountedDialog } from './MountedDialog'
import { useState, type RefObject } from 'react'
import { Button } from '@dorks/ui/button'
import { Checkbox } from '@dorks/ui/checkbox'
import { DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@dorks/ui/dialog'
import { Input } from '@dorks/ui/input'
import { EmptyState } from './EmptyState'

export type GroupVisibility = Record<string, boolean>
export type SessionGroupOption = { id: string; label: string; visibleByDefault: boolean }

export function useSessionGroupVisibility(storageKey: string) {
  const [visibility, setVisibility] = useState<GroupVisibility>(() => {
    try {
      const value: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '{}')
      return value && typeof value === 'object' && !Array.isArray(value) ? (value as GroupVisibility) : {}
    } catch {
      return {}
    }
  })
  const save = (next: GroupVisibility) => {
    setVisibility(next)
    try {
      localStorage.setItem(storageKey, JSON.stringify(next))
    } catch {
      // The selection still applies until the app reloads.
    }
  }
  return [visibility, save] as const
}

export function groupIsVisible(visibility: GroupVisibility, option: SessionGroupOption) {
  const choice = visibility[option.id]
  return typeof choice === 'boolean' ? choice : option.visibleByDefault
}

export function SessionGroupsDialog({
  builds,
  repos,
  visibility,
  onSave,
  onClose,
  menuRef,
}: {
  builds: SessionGroupOption[]
  repos: SessionGroupOption[]
  visibility: GroupVisibility
  onSave: (visibility: GroupVisibility) => void
  onClose: () => void
  menuRef: RefObject<HTMLButtonElement | null>
}) {
  const [draft, setDraft] = useState(visibility)
  const [query, setQuery] = useState('')
  const filter = query.trim().toLowerCase()
  const matches = (option: SessionGroupOption) => option.label.toLowerCase().includes(filter)
  const sections = [
    { label: 'Builds', options: builds.filter(matches) },
    { label: 'Repositories', options: repos.filter(matches) },
  ].filter(({ options }) => options.length > 0)

  return (
    <MountedDialog onClose={onClose}>
      <DialogContent finalFocus={menuRef} className="flex max-h-[calc(100dvh-2rem)] flex-col">
        <DialogHeader>
          <DialogTitle>Customize sidebar</DialogTitle>
          <DialogDescription>Choose which builds and repositories group the workers in the sidebar.</DialogDescription>
        </DialogHeader>
        {builds.length + repos.length > 0 ? (
          <div data-slot="dialog-body" className="flex min-h-0 flex-col gap-3">
            <Input placeholder="Search builds and repositories" aria-label="Search builds and repositories" value={query} onChange={(event) => setQuery(event.target.value)} />
            <div className="min-h-0 overflow-y-auto overscroll-contain">
              {sections.map(({ label, options }) => (
                <fieldset key={label} className="mb-3 min-w-0 last:mb-0">
                  <legend className="px-2 py-1 text-xs text-muted-foreground">{label}</legend>
                  {options.map((option) => (
                    <label key={option.id} className="flex min-h-8 cursor-pointer items-center gap-2 rounded-md px-2 py-1 hover:bg-accent">
                      <Checkbox checked={groupIsVisible(draft, option)} onCheckedChange={(checked) => setDraft((current) => ({ ...current, [option.id]: checked }))} />
                      <span className="min-w-0 wrap-anywhere">{option.label}</span>
                    </label>
                  ))}
                </fieldset>
              ))}
              {sections.length === 0 && (
                <p role="status" className="px-2 py-2 text-sm text-muted-foreground">
                  No matching builds or repositories
                </p>
              )}
            </div>
          </div>
        ) : (
          <EmptyState figure="drawer" title="No builds or repositories yet" />
        )}
        <DialogFooter>
          <DialogClose render={<Button size="sm" variant="outline" />}>Cancel</DialogClose>
          <Button
            size="sm"
            disabled={draft === visibility}
            onClick={() => {
              onSave(draft)
              onClose()
            }}
          >
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </MountedDialog>
  )
}
