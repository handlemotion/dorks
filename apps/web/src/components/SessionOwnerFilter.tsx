import { ChevronDownIcon } from '@dorks/ui/icons'
import { Button } from '@dorks/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@dorks/ui/dropdown-menu'
import { LOGOS, Logo } from '@dorks/ui/logo'
import { OwnerAvatar } from './RepoAvatar'

const ALL = ''

/**
 * The Sessions page’s GitHub owner filter. Shown when there are multiple owners to choose from or an owner is selected.
 */
export function SessionOwnerFilter({ owners, scope, setScope }: { owners: string[]; scope: string; setScope: (scope: string) => void }) {
  if (owners.length < 2 && !scope) return null
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger render={<Button variant="ghost" size="sm" aria-label={`Filter workers by GitHub owner, currently ${scope || 'all owners'}`} />}>
        {scope ? <OwnerAvatar owner={scope} size={16} /> : <Logo {...LOGOS.github} className="size-4 shrink-0" />}
        <span className="max-w-24 truncate">{scope || 'All owners'}</span>
        <ChevronDownIcon aria-hidden className="text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuGroup>
          <DropdownMenuLabel>GitHub owner</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={scope} onValueChange={(value) => setScope(value as string)}>
            <DropdownMenuRadioItem value={ALL} closeOnClick>
              <Logo {...LOGOS.github} className="-mx-px size-4 shrink-0" />
              <span className="min-w-0 flex-1 truncate">All owners</span>
            </DropdownMenuRadioItem>
            {owners.map((owner) => (
              <DropdownMenuRadioItem key={owner} value={owner} closeOnClick>
                <OwnerAvatar owner={owner} />
                <span className="min-w-0 flex-1 truncate">{owner}</span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
