import type { ComponentProps } from 'react'
import { EmptyState } from '../../EmptyState'

/** A raised surface for an empty page or section. Auto margins center it when the parent has room. */
export function SettingsEmptyState(props: ComponentProps<typeof EmptyState>) {
  return (
    <div
      data-slot="settings-empty"
      className="my-auto flex min-h-80 w-full min-w-0 max-w-3xl shrink-0 flex-col self-center rounded-lg border border-surface-line bg-surface [--hairline-plate:var(--surface)] sm:min-h-96 dark:[--hairline-edge:color-mix(in_srgb,var(--foreground)_50%,var(--surface))] dark:[--hairline-mid:color-mix(in_srgb,var(--foreground)_35%,var(--surface))] dark:[--hairline-lo:color-mix(in_srgb,var(--foreground)_20%,var(--surface))]"
    >
      <EmptyState {...props} />
    </div>
  )
}
