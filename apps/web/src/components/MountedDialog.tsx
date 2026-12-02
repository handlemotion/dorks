import type { ReactNode } from 'react'
import { Dialog } from '@dorks/ui/dialog'

/** A dialog whose parent mounts it when opened and unmounts it on close. */
export function MountedDialog({ children, onClose }: { children: ReactNode; onClose: () => void }) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      {children}
    </Dialog>
  )
}
