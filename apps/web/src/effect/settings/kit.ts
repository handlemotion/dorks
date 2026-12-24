import type { View } from '@effect/ui'
import type { Html } from '@effect/ui/html'

/**
 * The settings kit (components/settings/kit.tsx) as Effect UI view functions, with the same classes. Only the pieces a ported page uses
 * are here; port the rest of kit.tsx as pages move over, and delete kit.tsx once no React page uses it.
 */

/** A section's anchor, for the page's table of contents (as in kit.tsx). */
const sectionId = (title: string) =>
  title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')

/** The page's stack of islands, 20px apart. */
export const SettingsSections = <M>(h: Html.H<M>) => h.div.class('flex flex-col gap-5')

/** A titled set of groups. The title is a quiet sentence-case label above the island card. */
export const SettingsSection = <M, C extends View.Children<M>>(h: Html.H<M>, options: { readonly title: string; readonly description?: string; readonly children: C }) =>
  h.section
    .attr('id', sectionId(options.title))
    .attr('data-settings-section', options.title)
    .attr('aria-label', options.title)
    .class('flex min-w-0 scroll-mt-8 flex-col gap-2')
    .children(
      h.div
        .class('flex min-w-0 flex-col gap-0.5 px-1')
        .children(
          h.h2.class('text-[13px] leading-snug font-normal text-muted-foreground').children(options.title),
          options.description && h.p.class('text-[12px] leading-snug text-pretty text-muted-foreground').children(options.description),
        ),
      h.div.class('flex min-w-0 flex-col gap-2.5').children(options.children),
    )

/** A rounded 12px island card. */
export const SettingsGroup = <M>(h: Html.H<M>) =>
  h.div.class(
    '@container flex min-w-0 flex-col divide-y divide-black/[0.07] overflow-hidden rounded-[12px] border border-black/[0.075] bg-surface dark:divide-white/[0.075] dark:border-white/[0.08] dark:bg-[oklch(0.255_0_0)]',
  )

const ROW = 'flex min-h-[52px] w-full min-w-0 items-center justify-between gap-3 px-3 py-2.5 text-start'

/** The generic row: text on the left, any control on the right. */
export const SettingsRow = <M, C extends View.Children<M>>(h: Html.H<M>, options: { readonly label: string; readonly description?: string; readonly control: C }) =>
  h.div
    .attr('data-slot', 'settings-row')
    .class(ROW)
    .children(
      h.div
        .class('flex min-w-0 flex-1 items-center gap-3')
        .children(
          h.div
            .class('flex min-w-0 flex-1 flex-col gap-1')
            .children(
              h.span.class('block min-w-0 truncate text-sm leading-4 text-foreground').children(options.label),
              options.description && h.div.class('text-xs leading-4 text-pretty text-muted-foreground').children(options.description),
            ),
        ),
      h.div.class('flex min-w-0 shrink-0 items-center gap-2 @md:justify-end').children(options.control),
    )
