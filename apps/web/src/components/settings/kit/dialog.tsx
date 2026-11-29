import type { ReactNode } from 'react'
import { DialogDescription, DialogHeader, DialogTitle } from '@dorks/ui/dialog'

/**
 * A settings dialog's title and its one-sentence description, at the app's sizes (13px title, 13px description, 8px apart). Every
 * dialog on a settings or builds page starts with this instead of restyling DialogHeader, DialogTitle and DialogDescription.
 */
export function SettingsDialogHeader({ title, description }: { title: ReactNode; description?: ReactNode }) {
  return (
    <DialogHeader className="gap-2">
      <DialogTitle className="text-sm font-medium">{title}</DialogTitle>
      {description && <DialogDescription className="text-sm leading-5">{description}</DialogDescription>}
    </DialogHeader>
  )
}
