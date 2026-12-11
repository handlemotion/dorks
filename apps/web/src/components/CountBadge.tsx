import { cn } from '@dorks/ui/cn'

/**
 * A count beside a nav row (Builds: agents' changes to review): white figures on the brand blue, 16px tall. One digit sits in a squircle,
 * a rounded square with continuous corners (`corner-shape: squircle` over a full radius); two or more widen it into a pill with the same
 * ends. A browser without corner-shape (WebKit, so the macOS app) gets a 5px radius, the nearest plain rounded square. The figure is
 * centred on its cap height, not its line box (`text-box` trims to the digits), in tabular figures, so 1, 8 and 88 all sit optically
 * centred.
 */
export function CountBadge({ count, label, className }: { count: number; label?: string; className?: string }) {
  return (
    <span
      aria-label={label}
      data-slot="count-badge"
      className={cn(
        'inline-flex h-4 min-w-4 shrink-0 items-center justify-center bg-brand px-1 text-[11px] leading-4 text-brand-foreground tabular-nums',
        'rounded-[5px] supports-[corner-shape:squircle]:rounded-full supports-[corner-shape:squircle]:[corner-shape:squircle]',
        className,
      )}
    >
      {/* A block trimmed to the digits' cap height and baseline, so centring it centres the figures themselves. */}
      <span className="block [text-box:trim-both_cap_alphabetic]">{count}</span>
    </span>
  )
}
