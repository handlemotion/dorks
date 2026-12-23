import { ChevronDownIcon, LaptopIcon } from '@dorks/ui/icons'
import { DORK_LOCATIONS, LOCATION_NAMES, type DorkLocation } from '@dorks/shared'
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@dorks/ui/dropdown-menu'
import { InputGroupButton } from '@dorks/ui/input-group'
import { AppleLogo, UbuntuLogo } from './OsLogos'

// Where a new session runs: Linux, its own cloud sandbox (the default); Mac, a macOS VM on the workspace's Namespace account with Xcode and
// simulators (docs/mac-workers.md); or Local, on the owner's computer with the CLIs installed there (docs/local-dorks.md). A choice
// this client cannot make yet is disabled, with why in its tooltip (`unavailable`). Each option is one row: its mark, its name and the
// check, with no description under it.

/** The new session's location, how to change it, and why a location cannot be picked yet. */
export interface LocationChoice {
  value: DorkLocation
  onChange: (location: DorkLocation) => void
  unavailable?: Partial<Record<DorkLocation, string>>
}

/** "this Mac" in the desktop app; the dev web app may run elsewhere. */
export const HERE = typeof navigator !== 'undefined' && /Mac/.test(navigator.userAgent) ? 'this Mac' : 'this computer'

/** Each location's mark: the Ubuntu mark for cloud sandboxes, the Apple logo for Mac (OsLogos), a laptop for Local. */
export const LOCATION_ICONS = { cloud: UbuntuLogo, mac: AppleLogo, local: LaptopIcon } as const satisfies Record<DorkLocation, unknown>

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
            className="h-7 gap-1.5 px-2 text-[13px] text-muted-foreground hover:text-foreground @max-[440px]/composer:[&>svg:last-child]:hidden"
          />
        }
      >
        <Icon className="size-3.5" />
        <span className="@max-[440px]/composer:hidden">{LOCATION_NAMES[choice.value]}</span>
        <ChevronDownIcon />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-40">
        <DropdownMenuRadioGroup value={choice.value} onValueChange={(v) => choice.onChange(v as DorkLocation)}>
          {DORK_LOCATIONS.map((l) => {
            const ItemIcon = LOCATION_ICONS[l]
            const why = choice.unavailable?.[l]
            return (
              <DropdownMenuRadioItem key={l} value={l} closeOnClick disabled={!!why} title={why}>
                <ItemIcon />
                {LOCATION_NAMES[l]}
              </DropdownMenuRadioItem>
            )
          })}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
