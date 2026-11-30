import type { ReactNode } from 'react'

/**
 * A card that explains one thing about the page, at its top: the graphic on the left (on the `--app` fill, 6px inside the card's 8px),
 * then a title, one or two lines and one action (a small outline button, usually to the docs). Stacks on a narrow column. No shadow,
 * no border in dark; one per page at most.
 */
export function SettingsFeatureCard({ graphic, title, description, action }: { graphic: ReactNode; title: string; description: ReactNode; action?: ReactNode }) {
  return (
    <section className="grid min-w-0 gap-2 rounded-[8px] border border-border bg-surface p-2 sm:grid-cols-2 dark:border-transparent">
      <div aria-hidden className="flex min-h-44 items-center justify-center overflow-hidden rounded-[6px] bg-app p-5">
        {graphic}
      </div>
      <div className="flex min-w-0 flex-col items-start gap-1.5 px-3 py-3 sm:py-4">
        <h2 className="text-[15px] leading-6 font-normal! text-foreground">{title}</h2>
        <p className="text-sm text-muted-foreground">{description}</p>
        {action && <div className="mt-auto pt-4">{action}</div>}
      </div>
    </section>
  )
}
