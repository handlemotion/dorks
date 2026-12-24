import type { ReactNode } from 'react'
import { CheckIcon } from '@dorks/ui/icons'
import { cn } from '@dorks/ui/cn'

/**
 * A choice between two or three short options inside a card (Monthly / Yearly): a 32px strip, 6px inside the card's 8px, 4px
 * segments inside that. Not a substitute for a select in a row: rows use `SettingsSelectRow`.
 */
export function SettingsSegmented<V extends string>({ label, value, options, onChange }: { label: string; value: V; options: readonly { value: V; label: string }[]; onChange: (v: V) => void }) {
  return (
    <div role="radiogroup" aria-label={label} className="grid h-8 auto-cols-fr grid-flow-col gap-0.5 rounded-[8px] bg-black/[0.055] p-0.5 dark:bg-white/[0.08]">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={cn(
            'rounded-[6px] text-[13px] font-normal text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/30',
            value === o.value && 'bg-surface text-foreground dark:bg-white/[0.14]',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

/** Where a segmented choice sits on a card that has none: the card's state (Current plan), in the same 32px strip. */
export function SettingsCardState({ children }: { children: ReactNode }) {
  return <div className="flex h-8 items-center justify-center rounded-[8px] bg-black/[0.035] text-[13px] text-muted-foreground dark:bg-white/[0.05]">{children}</div>
}

/**
 * A plan, as a card in our proportions: the strip on top (`SettingsSegmented` or `SettingsCardState`), its name, the price large with
 * `/mo` and how it is billed, what it includes, and its action at the foot (a full-width Button). 12px island card with hairline border,
 * no shadow; the price is the one 32px number on a settings page (DESIGN.md). Cards side by side sit in a two-column grid.
 */
export function SettingsPlanCard({
  name,
  cents,
  billed,
  features,
  current,
  top,
  testId,
  children,
}: {
  name: string
  /** Per month, in cents. */
  cents: number
  billed: string
  features: readonly string[]
  current?: boolean
  top: ReactNode
  testId?: string
  children?: ReactNode
}) {
  return (
    <div
      data-testid={testId}
      aria-current={current || undefined}
      className={cn(
        'flex min-w-0 flex-col gap-4 rounded-[12px] border border-black/[0.075] bg-surface p-2.5 pb-3.5 dark:border-white/[0.08] dark:bg-[oklch(0.255_0_0)]',
        current && 'border-foreground/20 dark:border-white/[0.2]',
      )}
    >
      {top}
      <div className="flex flex-col gap-2 px-2">
        <span className="text-sm">{name}</span>
        <span className="flex items-baseline gap-0.5 tabular-nums">
          <span className="self-start pt-1 text-sm">$</span>
          <span className="text-[32px] leading-none tracking-tight">{(cents / 100).toFixed(cents % 100 ? 2 : 0)}</span>
          <span className="text-sm text-muted-foreground">/mo</span>
        </span>
        <span className="text-xs text-muted-foreground">{billed}</span>
      </div>
      <ul className="flex flex-1 flex-col gap-2.5 px-2 text-sm">
        {features.map((f) => (
          <li key={f} className="flex items-center gap-2.5">
            <span aria-hidden className="grid size-4 shrink-0 place-items-center rounded-full bg-foreground/6">
              <CheckIcon className="size-2.5" />
            </span>
            {f}
          </li>
        ))}
      </ul>
      {children && <div className="px-1">{children}</div>}
    </div>
  )
}

/** Plan cards side by side, two across from a phone's width up. */
export function SettingsPlanGrid({ children }: { children: ReactNode }) {
  return <div className="grid gap-2.5 sm:grid-cols-2">{children}</div>
}
