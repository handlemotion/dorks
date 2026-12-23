import { ROW } from '@dorks/ui/row'

/**
 * The sidebar's rows and labels. Rows are 32px with 2px between them; a hover fill (`useRowHover`) springs between rows instead of
 * each row painting its own, and the selected row keeps a quiet fill that darkens one step while the hover sits on it.
 * `sidebar-row` is what the hover measures. The row itself is `@dorks/ui`'s `ROW`, which the menus' rows share, 2px taller and rounder (9px).
 */
export const SIDEBAR_ROW = [
  ROW.replace('h-[30px]', 'h-8').replace('rounded-[6px]', 'rounded-[9px]'),
  'sidebar-row z-10 w-full cursor-pointer',
  'data-[active=true]:bg-foreground/[0.05] data-[active=true]:text-foreground aria-[current=page]:bg-foreground/[0.05] aria-[current=page]:text-foreground',
  'data-fluid-hover-active:data-[active=true]:bg-foreground/[0.08] data-fluid-hover-active:aria-[current=page]:bg-foreground/[0.08]',
].join(' ')

/** A row that hugs its content in the title bar (the org switcher in a browser): outside the rows' shared hover, so it paints its own. */
export const SIDEBAR_ROW_HUG = 'w-auto shrink hover:bg-foreground/[0.05]'

/** A group's label: 28px, the small size, muted. */
export const SIDEBAR_SECTION = 'flex h-7 min-w-0 shrink-0 items-center px-2 text-xs text-muted-foreground'

/** The title bar's icon buttons (the toggle, back and forward): 28px square, as tall as the workspace switcher, with a 14px icon, filled only on hover. */
export const SIDEBAR_ICON_BUTTON = "size-7 rounded-[6px] text-muted-foreground hover:bg-foreground/[0.05] hover:text-foreground aria-expanded:bg-foreground/[0.05] [&_svg:not([class*='size-'])]:size-4"

/** The main sidebar's default width in px. */
export const SIDEBAR_WIDTH = 320

/** A second navbar column's width in px (Plugins): narrower than the sidebar, so the page keeps its room. */
export const NAV_COLUMN_WIDTH = 300
