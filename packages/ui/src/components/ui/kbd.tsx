import { cn } from "cn"

function Kbd({ className, ...props }: React.ComponentProps<"kbd">) {
  return (
    <kbd
      data-slot="kbd"
      className={cn(
        "pointer-events-none inline-flex h-[18px] w-fit min-w-[18px] items-center justify-center gap-0.5 rounded-[4px] bg-foreground/[0.04] px-1 font-sans text-[11px] leading-none font-medium text-muted-foreground select-none in-data-[slot=input-group]:bg-input dark:bg-foreground/[0.07] in-data-[slot=tooltip-content]:bg-(--tip-foreground)/20 in-data-[slot=tooltip-content]:text-(--tip-foreground) dark:in-data-[slot=tooltip-content]:bg-(--tip-foreground)/10 [&_svg:not([class*='size-'])]:size-2.5",
        className
      )}
      {...props}
    />
  )
}

function KbdGroup({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <kbd
      data-slot="kbd-group"
      className={cn("inline-flex items-center gap-0.5", className)}
      {...props}
    />
  )
}

export { Kbd, KbdGroup }
