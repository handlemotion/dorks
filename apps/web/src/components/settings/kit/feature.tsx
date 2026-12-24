import { cn } from '@dorks/ui/cn'
import type { ReactNode } from 'react'

/**
 * A card that explains one thing about the page, at its top: the graphic on the left (on the `--app` fill unless `graphicClassName` gives
 * it its own, 6px inside the card's 8px, close to its edges),
 * then a title, one or two lines and one action (a small outline button, usually to the docs). Stacks on a narrow column. No shadow,
 * no border in dark; one per page at most.
 */
export function SettingsFeatureCard({
  graphic,
  graphicClassName,
  title,
  description,
  action,
}: {
  graphic: ReactNode
  graphicClassName?: string
  title: string
  description: ReactNode
  action?: ReactNode
}) {
  return (
    <section className="grid min-w-0 gap-2 rounded-[12px] border border-black/[0.075] bg-surface p-2 sm:grid-cols-2 dark:border-white/[0.08] dark:bg-[oklch(0.255_0_0)]">
      <div aria-hidden className={cn('flex min-h-40 items-center justify-center overflow-hidden rounded-[8px] bg-app p-2', graphicClassName)}>
        {graphic}
      </div>
      <div className="flex min-w-0 flex-col items-start gap-1.5 px-3 pt-2 pb-3">
        <h2 className="text-[15px] leading-6 font-medium text-foreground">{title}</h2>
        <p className="text-[13px] leading-relaxed text-muted-foreground">{description}</p>
        {action && <div className="mt-auto pt-4">{action}</div>}
      </div>
    </section>
  )
}
