"use client";

// The app's menu: a fluid hover fill that springs between rows,
// a hairline and the one soft drop shadow the app allows. Its rows are the sidebar's (`ROW`), one line each:
// the popup grows to its longest row (at least its trigger, at most the room it has), so a label never wraps.

import * as React from "react";
import { Menu as MenuPrimitive } from "@base-ui/react/menu";

import { cn } from "cn";
import { FluidHoverHighlight } from "#ui/fluid-hover-highlight";
import { useFluidHoverList } from "#hooks/use-fluid-hover-list";
import {
  MENU_HELD_SELECTOR,
  MENU_HIGHLIGHTED_SELECTOR,
  MENU_ITEM_SELECTOR,
  MENU_HIGHLIGHT_CLASS,
} from "#lib/menu-fluid-hover";
import { ChevronRightIcon, CheckIcon } from "lucide-react";
import { ROW } from "#lib/row";
import { LocalBoundary } from "../local-boundary"

/** A menu row: the app's one row (`ROW`, the sidebar's), fading its colour as the fill springs between rows. */
const MENU_ROW = cn(ROW, "cursor-default transition-[color] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] data-disabled:opacity-50 data-inset:pl-8 motion-reduce:transition-none");

/**
 * The menu popup: a hairline and the app's one soft shadow. Shared with the context menu so there is still only one. The shadow is
 * only under the menu: each layer's spread is minus its blur, so nothing shows at the sides or the top. A menu taller
 * than the room it has still scrolls, but without a scrollbar track (a classic always-on bar dwarfs a menu's rows).
 */
export const MENU_POPUP_CLASS =
  "relative z-50 flex max-h-(--available-height) min-w-40 flex-col gap-0.5 overflow-x-hidden overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden rounded-[10px] border border-border bg-popover p-1 text-popover-foreground shadow-[0_2px_3px_-3px_rgb(0_0_0/0.06),0_10px_12px_-12px_rgb(0_0_0/0.10)] outline-none";

function DropdownMenu({ ...props }: MenuPrimitive.Root.Props) {
  return <MenuPrimitive.Root data-slot="dropdown-menu" {...props} />;
}

function DropdownMenuPortal({ ...props }: MenuPrimitive.Portal.Props) {
  return <MenuPrimitive.Portal data-slot="dropdown-menu-portal" {...props} />;
}

function DropdownMenuTrigger({ ...props }: MenuPrimitive.Trigger.Props) {
  return <MenuPrimitive.Trigger data-slot="dropdown-menu-trigger" {...props} />;
}

function DropdownMenuContent({
  anchor,
  align = "start",
  alignOffset = 0,
  collisionAvoidance,
  side = "bottom",
  sideOffset = 4,
  className,
  children,
  ...props
}: MenuPrimitive.Popup.Props &
  Pick<
    MenuPrimitive.Positioner.Props,
    "anchor" | "align" | "alignOffset" | "collisionAvoidance" | "side" | "sideOffset"
  >) {
  const hover = useFluidHoverList({
    itemSelector: MENU_ITEM_SELECTOR,
    highlightedSelector: MENU_HIGHLIGHTED_SELECTOR,
    heldSelector: MENU_HELD_SELECTOR,
  });
  return (
    <LocalBoundary name="menu">
    <MenuPrimitive.Portal>
      <MenuPrimitive.Positioner
        className="isolate z-50 outline-none"
        anchor={anchor}
        align={align}
        alignOffset={alignOffset}
        collisionAvoidance={collisionAvoidance}
        side={side}
        sideOffset={sideOffset}
      >
        <MenuPrimitive.Popup
          data-slot="dropdown-menu-content"
          {...hover.containerProps}
          onClick={(event) => {
            hover.containerProps.onClick(event);
            event.stopPropagation();
          }}
          className={cn(
            MENU_POPUP_CLASS, "w-max min-w-[max(10rem,var(--anchor-width))] max-w-(--available-width)",
            className,
          )}
          {...props}
        >
          <FluidHoverHighlight
            {...hover.highlightProps}
            className={MENU_HIGHLIGHT_CLASS}
          />
          {children}
        </MenuPrimitive.Popup>
      </MenuPrimitive.Positioner>
    </MenuPrimitive.Portal>
    </LocalBoundary>
  );
}

function DropdownMenuGroup({ className, ...props }: MenuPrimitive.Group.Props) {
  return (
    <MenuPrimitive.Group
      data-slot="dropdown-menu-group"
      className={cn("flex flex-col gap-0.5", className)}
      {...props}
    />
  );
}

function DropdownMenuLabel({
  className,
  inset,
  ...props
}: MenuPrimitive.GroupLabel.Props & {
  inset?: boolean;
}) {
  return (
    <MenuPrimitive.GroupLabel
      data-slot="dropdown-menu-label"
      data-inset={inset}
      className={cn(
        "flex min-h-[28px] items-center px-2 py-0 text-xs leading-none font-normal text-muted-foreground data-inset:pl-8",
        className,
      )}
      {...props}
    />
  );
}

function DropdownMenuItem({
  className,
  inset,
  variant = "default",
  ...props
}: MenuPrimitive.Item.Props & {
  inset?: boolean;
  variant?: "default" | "destructive";
}) {
  return (
    <MenuPrimitive.Item
      data-slot="dropdown-menu-item"
      data-inset={inset}
      data-variant={variant}
      className={cn(
        MENU_ROW,
        "group/dropdown-menu-item data-[variant=destructive]:text-destructive data-[variant=destructive]:data-highlighted:text-destructive data-[variant=destructive]:[&_svg]:text-destructive",
        className,
      )}
      {...props}
    />
  );
}

function DropdownMenuLinkItem({
  className,
  inset,
  ...props
}: MenuPrimitive.LinkItem.Props & {
  inset?: boolean;
}) {
  return (
    <MenuPrimitive.LinkItem
      data-slot="dropdown-menu-link-item"
      data-inset={inset}
      className={cn(
        MENU_ROW,
        className,
      )}
      {...props}
    />
  );
}

function DropdownMenuSub({ ...props }: MenuPrimitive.SubmenuRoot.Props) {
  return <MenuPrimitive.SubmenuRoot data-slot="dropdown-menu-sub" {...props} />;
}

function DropdownMenuSubTrigger({
  className,
  closeDelay = 150,
  inset,
  children,
  openOnHover = true,
  ...props
}: MenuPrimitive.SubmenuTrigger.Props & {
  inset?: boolean;
}) {
  return (
    <MenuPrimitive.SubmenuTrigger
      closeDelay={closeDelay}
      data-slot="dropdown-menu-sub-trigger"
      data-inset={inset}
      openOnHover={openOnHover}
      className={cn(
        MENU_ROW,
        "data-popup-open:text-foreground",
        className,
      )}
      {...props}
    >
      {children}
      <ChevronRightIcon className="ml-auto text-muted-foreground" />
    </MenuPrimitive.SubmenuTrigger>
  );
}

function DropdownMenuSubContent({
  align = "start",
  alignOffset = -5,
  side = "right",
  sideOffset = 3,
  className,
  ...props
}: React.ComponentProps<typeof DropdownMenuContent>) {
  return (
    <DropdownMenuContent
      data-slot="dropdown-menu-sub-content"
      className={cn("w-auto min-w-[96px]", className)}
      align={align}
      alignOffset={alignOffset}
      side={side}
      sideOffset={sideOffset}
      {...props}
    />
  );
}

function DropdownMenuCheckboxItem({
  className,
  children,
  checked,
  inset,
  ...props
}: MenuPrimitive.CheckboxItem.Props & {
  inset?: boolean;
}) {
  return (
    <MenuPrimitive.CheckboxItem
      data-slot="dropdown-menu-checkbox-item"
      data-inset={inset}
      className={cn(
        MENU_ROW,
        "pr-8 data-checked:bg-foreground/[0.05] data-checked:text-foreground",
        className,
      )}
      checked={checked}
      {...props}
    >
      <span
        className="pointer-events-none absolute right-2 flex size-3.5 items-center justify-center"
        data-slot="dropdown-menu-checkbox-item-indicator"
      >
        <MenuPrimitive.CheckboxItemIndicator>
          <CheckIcon className="size-3.5" />
        </MenuPrimitive.CheckboxItemIndicator>
      </span>
      {children}
    </MenuPrimitive.CheckboxItem>
  );
}

function DropdownMenuRadioGroup({ className, ...props }: MenuPrimitive.RadioGroup.Props) {
  return (
    <MenuPrimitive.RadioGroup
      data-slot="dropdown-menu-radio-group"
      className={cn("flex flex-col gap-0.5", className)}
      {...props}
    />
  );
}

function DropdownMenuRadioItem({
  className,
  children,
  inset,
  ...props
}: MenuPrimitive.RadioItem.Props & {
  inset?: boolean;
}) {
  return (
    <MenuPrimitive.RadioItem
      data-slot="dropdown-menu-radio-item"
      data-inset={inset}
      className={cn(
        MENU_ROW,
        "pr-7 data-checked:bg-foreground/[0.05] data-checked:text-foreground",
        className,
      )}
      {...props}
    >
      <span
        className="pointer-events-none absolute right-2 flex size-3.5 items-center justify-center"
        data-slot="dropdown-menu-radio-item-indicator"
      >
        <MenuPrimitive.RadioItemIndicator>
          <CheckIcon className="size-3.5" />
        </MenuPrimitive.RadioItemIndicator>
      </span>
      {children}
    </MenuPrimitive.RadioItem>
  );
}

function DropdownMenuSeparator({ className, ...props }: MenuPrimitive.Separator.Props) {
  return (
    <MenuPrimitive.Separator
      data-slot="dropdown-menu-separator"
      className={cn("-mx-1 my-1 h-px bg-border", className)}
      {...props}
    />
  );
}

function DropdownMenuShortcut({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="dropdown-menu-shortcut"
      className={cn(
        "ml-auto pl-4 text-xs tracking-widest text-muted-foreground",
        className,
      )}
      {...props}
    />
  );
}

export {
  DropdownMenu,
  DropdownMenuPortal,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuItem,
  DropdownMenuLinkItem,
  DropdownMenuCheckboxItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
};
