import type { ComponentProps } from 'react'
import { EmptyState } from '../../EmptyState'

/** A raised surface for an empty page or section. It fills the available height and centers its contents. */
export function SettingsEmptyState(props: ComponentProps<typeof EmptyState>) {
  return (
    <div data-slot="settings-empty" className="flex min-h-80 w-full min-w-0 max-w-3xl flex-auto flex-col self-center rounded-lg border border-surface-line bg-surface sm:min-h-96">
      <EmptyState {...props} />
    </div>
  )
}
