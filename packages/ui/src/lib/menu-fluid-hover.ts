/** Every row Base UI renders in a menu, links and submenu triggers included. */
export const MENU_ITEM_SELECTOR = "[role='menuitem'], [role='menuitemradio'], [role='menuitemcheckbox']"

/** Base UI marks the row it highlights (pointer or keyboard) with this. */
export const MENU_HIGHLIGHTED_SELECTOR = "[data-highlighted]"

/** Base UI marks a submenu trigger with this while its submenu is open: it stays lit while the pointer is in the submenu. */
export const MENU_HELD_SELECTOR = "[data-popup-open]"

/** The fill a menu's fluid hover highlight takes for its lit row: the sidebar's grey, a destructive row's too (its label and icon carry the red). */
export const MENU_HIGHLIGHT_CLASS = "bg-foreground/[0.05] dark:bg-foreground/[0.08]"
