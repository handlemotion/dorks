/**
 * The app's one row: the sidebar's rows and every menu's rows (dropdown, context, submenu triggers) are built on it, so they share
 * their height, padding, type, icon size, colour and hover. 30px, 6px corners, 8px across, a 14px icon 8px before the 14px label.
 * The label is the quiet text colour and comes up to the full one under the pointer (`hover`) or the keyboard (`data-highlighted`,
 * Base UI's mark); icons take the label's colour. The hover fill itself is a separate spring that moves between rows (`FluidHoverHighlight`).
 */
export const ROW =
  "relative flex h-[30px] min-w-0 shrink-0 items-center gap-2 rounded-[6px] px-2 text-left text-sm leading-5 whitespace-nowrap text-foreground/75 outline-none select-none hover:text-foreground data-highlighted:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring [&_svg]:pointer-events-none [&_svg]:size-3.5 [&_svg]:shrink-0"
