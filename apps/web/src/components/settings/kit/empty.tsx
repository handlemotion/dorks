import type { ComponentProps } from 'react'
import { EmptyState } from '../../EmptyState'

/** A raised surface for an empty page or section. It fills the available height and centers its contents. */
export function SettingsEmptyState(props: ComponentProps<typeof EmptyState>) {
  return (
    <div
      data-slot="settings-empty"
      className="flex min-h-80 w-full min-w-0 flex-auto flex-col self-center rounded-[12px] border border-black/[0.075] bg-surface sm:min-h-96 dark:border-white/[0.08] dark:bg-[oklch(0.255_0_0)]"
    >
      <EmptyState {...props} />
    </div>
  )
}
