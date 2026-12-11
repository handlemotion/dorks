import { AppleIcon, ChevronDownIcon, LaptopIcon, ServerIcon } from 'lucide-react'
import { DORK_LOCATIONS, LOCATION_NAMES, type DorkLocation } from '@dorks/shared'
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@dorks/ui/dropdown-menu'
import { InputGroupButton } from '@dorks/ui/input-group'

// Where a new session runs: Linux, its own cloud sandbox (the default); Mac, a macOS VM on the workspace's Namespace account with Xcode and
// simulators (docs/mac-workers.md); or Local, on the owner's computer with the CLIs installed there (docs/local-dorks.md). A choice
// this client cannot make yet is shown with why (`unavailable`).

/** The new session's location, how to change it, and why a location cannot be picked yet. */
export interface LocationChoice {
  value: DorkLocation
  onChange: (location: DorkLocation) => void
  unavailable?: Partial<Record<DorkLocation, string>>
}

/** "this Mac" in the desktop app; the dev web app may run elsewhere. */
export const HERE = typeof navigator !== 'undefined' && /Mac/.test(navigator.userAgent) ? 'this Mac' : 'this computer'

export const LOCATION_ICONS = { cloud: ServerIcon, mac: AppleIcon, local: LaptopIcon } as const satisfies Record<DorkLocation, unknown>
const DETAILS: Record<DorkLocation, string> = { cloud: 'In its own sandbox', mac: 'macOS with Xcode, billed per minute', local: `On ${HERE}, with your CLIs` }

export function LocationMenu({ choice, disabled }: { choice: LocationChoice; disabled?: boolean }) {
  const Icon = LOCATION_ICONS[choice.value]
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        disabled={disabled}
        render={
          <InputGroupButton
            size="sm"
            variant="ghost"
            data-testid="location-menu"
            aria-label={`Runs on: ${LOCATION_NAMES[choice.value]}`}
            className="h-7 gap-1.5 px-2 text-[13px] text-muted-foreground hover:text-foreground"
          />
        }
      >
        <Icon className="size-3.5" />
        <span>{LOCATION_NAMES[choice.value]}</span>
        <ChevronDownIcon />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-80">
        <DropdownMenuRadioGroup value={choice.value} onValueChange={(v) => choice.onChange(v as DorkLocation)}>
          {DORK_LOCATIONS.map((l) => {
            const ItemIcon = LOCATION_ICONS[l]
            const why = choice.unavailable?.[l]
            return (
              <DropdownMenuRadioItem key={l} value={l} closeOnClick disabled={!!why} title={why} className="h-auto items-start py-1.5">
                <ItemIcon className="mt-0.5" />
                <span className="flex min-w-0 flex-col whitespace-normal">
                  <span>{LOCATION_NAMES[l]}</span>
                  <span className="text-xs text-muted-foreground">{why ?? DETAILS[l]}</span>
                </span>
              </DropdownMenuRadioItem>
            )
          })}
        </DropdownMenuRadioGroup>
        {!choice.unavailable?.local && (
          <>
            <DropdownMenuSeparator />
            {/* Said once, where the choice is made: a local agent is not sandboxed. */}
            <p className="px-2 py-1.5 text-xs text-muted-foreground">Local agents run unsandboxed, as you, in their own clone of the repository.</p>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
