import { useState, type ReactNode } from 'react'
import { PlusIcon } from '@dorks/ui/icons'
import { MENU_POPUP_CLASS } from '@dorks/ui/dropdown-menu'
import { Popover, PopoverContent, PopoverTrigger } from '@dorks/ui/popover'
import { SETTINGS_ADD_ROW } from '../kit'

/**
 * A list's last row when what it adds is picked from another list (a repository): the add row opens a searchable menu under it.
 * `children` renders the menu's content and gets `close`.
 */
export function SettingsAddPicker({ label, disabled, children }: { label: string; disabled?: boolean; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger disabled={disabled} data-slot="settings-row" className={SETTINGS_ADD_ROW}>
        <PlusIcon aria-hidden className="size-4 shrink-0" />
        {label}
      </PopoverTrigger>
      <PopoverContent align="start" className={`${MENU_POPUP_CLASS} w-80 gap-0 p-0 ring-0`}>
        {open && children(() => setOpen(false))}
      </PopoverContent>
    </Popover>
  )
}
