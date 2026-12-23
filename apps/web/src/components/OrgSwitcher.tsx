import { useState, type FormEvent } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { ChevronUpIcon, ChevronDownIcon, LogInIcon, MailIcon, PlusIcon, SettingsIcon } from '@dorks/ui/icons'
import type { CloudOrg, CloudStatus } from '@dorks/client'
import { PLAN_NAMES, type PlanId } from '@dorks/shared'
import { Button } from '@dorks/ui/button'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@dorks/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@dorks/ui/dropdown-menu'
import { Input } from '@dorks/ui/input'
import { startCloudSignIn } from '../lib/cloudSignIn'
import { usePending } from '../lib/pending'
import { UserAvatar } from './AccountMenu'
import { OwnerAvatar } from './RepoAvatar'
import { orgName, useCloudPlace, useCloudInvitations } from './CloudPlace'
import { cn } from '@dorks/ui/cn'
import { Keys } from './Keys'
import { Tip } from './Tip'
import { SIDEBAR_ROW, SIDEBAR_ROW_HUG } from './sidebarChrome'
import { WEB_CHROME } from './WindowControls'

/** The switcher's row: the sidebar's first row, matching the nav rows beneath it. In a browser it hugs its name, opposite the sidebar toggle. */
const SWITCHER_ROW = cn(SIDEBAR_ROW, WEB_CHROME && SIDEBAR_ROW_HUG)

const PERSONAL = 'personal'

/** The plan, short, beside an org in the switcher: `Dorks Teams` -> `Teams`. */
const planLabel = (plan: PlanId | null) => (plan ? PLAN_NAMES[plan].replace(/^Dorks /, '') : null)

/**
 * An org's mark, 16px: the personal org is you (your Dorks Cloud picture, else your GitHub avatar, round like the account menu's); a team is its logo, or its
 * initial, on a 4px square like GitHub owners.
 */
export function OrgMark({
  org,
  login,
  owner,
  className,
}: {
  org: Pick<CloudOrg, 'name' | 'logo' | 'personal'> | null
  login?: string | null
  /** A team without a logo of its own: the GitHub account its Dorks GitHub App is installed on, whose avatar stands in. */
  owner?: string | null
  className?: string
}) {
  const [failed, setFailed] = useState<string | null>(null)
  const picture = useCloudPlace()?.cloud?.user?.image
  if (!org || org.personal) return <UserAvatar login={login} src={picture} className={className} />
  const box = cn('size-4 shrink-0 overflow-hidden rounded-[4px]', className)
  if (org.logo && failed !== org.logo) return <img alt="" src={org.logo} width={16} height={16} className={cn(box, 'object-cover')} onError={() => setFailed(org.logo)} />
  if (owner) return <OwnerAvatar owner={owner} className={className} />
  return (
    <span aria-hidden className={cn(box, 'grid place-items-center bg-foreground/[0.06] text-[10px] leading-none text-muted-foreground')}>
      {org.name.trim().charAt(0).toUpperCase() || '·'}
    </span>
  )
}

/**
 * The account button at the sidebar's foot: your picture with a chevron. In a team its logo sits on the picture's corner, so the
 * workspace still reads without its name.
 */
const FOOT_TRIGGER =
  'group/account flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-[6px] pr-1 pl-1 text-muted-foreground outline-none hover:bg-foreground/[0.05] hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring aria-expanded:bg-foreground/[0.05] aria-expanded:text-foreground'

function FootMark({ org, login, owner }: { org: CloudOrg | null; login?: string | null; owner?: string | null }) {
  const picture = useCloudPlace()?.cloud?.user?.image
  return (
    <span className="relative flex shrink-0">
      <UserAvatar login={login} src={picture} size={20} />
      {org && !org.personal && <OrgMark org={org} login={login} owner={owner} className="absolute -right-1 -bottom-1 size-3! rounded-[3px] ring-2 ring-(--app-sidebar-fill)" />}
    </span>
  )
}

function FootChevron() {
  return <ChevronUpIcon aria-hidden className="size-3 transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] group-aria-expanded/account:rotate-180 motion-reduce:transition-none" />
}

/** The switcher with no cloud behind it (design demos): the personal place alone. */
export function StaticOrgSwitcher({ login, foot }: { login?: string | null; foot?: boolean }) {
  if (foot)
    return (
      <span className={FOOT_TRIGGER} aria-label="Personal">
        <FootMark org={null} login={login} />
        <FootChevron />
      </span>
    )
  return (
    <div className={SWITCHER_ROW}>
      <OrgMark org={null} login={login} className="-mx-px" />
      <span className="min-w-0 truncate">Personal</span>
    </div>
  )
}

/**
 * The sidebar's switcher, its first row: where you work. Your personal org first (your name), then the teams you belong to (logo, name, plan), then
 * Create organization; signed out, Personal and Sign in to Dorks Cloud; Settings last. Picking an org points the whole app at the server behind it
 * (CloudPlace.tsx); which server that is, is decided inside the org, never listed here.
 */
export function OrgSwitcher({
  login,
  owner,
  foot,
}: {
  login?: string | null
  owner?: string | null
  /** The sidebar foot's account button: your picture and a chevron, the menu opening upwards. */ foot?: boolean
}) {
  const place = useCloudPlace()
  const navigate = useNavigate()
  const [creating, setCreating] = useState(false)
  const invitations = useCloudInvitations()
  if (!place) return <StaticOrgSwitcher login={login} foot={foot} />
  const { cloud, places, org, personal } = place
  const signedIn = !!cloud?.user
  const current = org ?? personal
  const teams = places?.orgs.filter((o) => !o.personal) ?? []
  const name = orgName(current, cloud)
  const pick = (id: string) => {
    if (!place.missingSlug && id === (current?.id ?? PERSONAL)) return
    place.chooseOrg(id === PERSONAL ? null : id)
    void navigate({ to: '/dorks', search: {} })
  }
  return (
    <>
      <DropdownMenu modal={false}>
        {foot ? (
          <Tip side="top" label={name}>
            <DropdownMenuTrigger aria-label={`Account and organization, currently ${name}`} className={FOOT_TRIGGER}>
              <FootMark org={current} login={login} owner={owner} />
              <FootChevron />
            </DropdownMenuTrigger>
          </Tip>
        ) : (
          <DropdownMenuTrigger aria-label={`Switch organization, currently ${name}`} className={cn(SWITCHER_ROW, 'aria-expanded:bg-foreground/[0.05] aria-expanded:text-foreground')}>
            <OrgMark org={current} login={login} owner={owner} className="-mx-px" />
            <span className="min-w-0 truncate">{name}</span>
            <ChevronDownIcon aria-hidden />
          </DropdownMenuTrigger>
        )}
        {/* A little wider than the sidebar's row, so long organization names fit. */}
        <DropdownMenuContent align="start" side={foot ? 'top' : 'bottom'} sideOffset={foot ? 6 : undefined} className="w-[max(calc(var(--anchor-width)+1.5rem),15rem)]">
          <DropdownMenuGroup>
            <DropdownMenuLabel>{signedIn ? cloud.user!.email : 'Organizations'}</DropdownMenuLabel>
            <DropdownMenuRadioGroup value={current?.id ?? PERSONAL} onValueChange={(v) => pick(v as string)}>
              <OrgItem value={personal?.id ?? PERSONAL} org={personal} cloud={cloud} login={login} />
              {teams.map((t) => (
                <OrgItem key={t.id} value={t.id} org={t} cloud={cloud} login={login} owner={t.id === current?.id ? owner : null} />
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuGroup>
          {cloud?.cloudUrl && (
            <>
              <DropdownMenuSeparator />
              {signedIn ? (
                <>
                  {invitations.length > 0 && (
                    <DropdownMenuItem onClick={() => void navigate({ to: '/settings/$page', params: { page: 'cloud' } })}>
                      <MailIcon />
                      Invitations
                      <span className="ms-auto text-xs text-muted-foreground tabular-nums">{invitations.length}</span>
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem onClick={() => setCreating(true)}>
                    <PlusIcon />
                    Create organization
                  </DropdownMenuItem>
                </>
              ) : (
                <DropdownMenuItem
                  onClick={() => {
                    // The browser signs in; Settings › Account says so and offers to open it again.
                    void startCloudSignIn(place.home).catch(() => {})
                    void navigate({ to: '/settings/$page', params: { page: 'cloud' } })
                  }}
                >
                  <LogInIcon />
                  Sign in to Dorks Cloud
                </DropdownMenuItem>
              )}
            </>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={() => void navigate({ to: '/settings' })}>
            <SettingsIcon />
            Settings
            <Keys keys={['mod', ',']} className="ms-auto" />
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <CreateOrgDialog open={creating} onOpenChange={setCreating} onCreated={(id) => pick(id)} />
    </>
  )
}

function OrgItem({ value, org, cloud, login, owner }: { value: string; org: CloudOrg | null; cloud: CloudStatus | undefined; login?: string | null; owner?: string | null }) {
  // Signed out the row is already named Personal; signed in it is your name, marked Personal.
  // Every workspace shows its plan (Free, Teams, Cloud): what it costs.
  const trailing = !org ? null : planLabel(org.plan ?? 'local')
  return (
    <DropdownMenuRadioItem value={value} closeOnClick>
      <OrgMark org={org} login={login} owner={owner} />
      <span className="min-w-0 flex-1 truncate">{orgName(org, cloud)}</span>
      {trailing && <span className="shrink-0 text-xs text-muted-foreground">{trailing}</span>}
    </DropdownMenuRadioItem>
  )
}

export function CreateOrgDialog({ open, onOpenChange, onCreated }: { open: boolean; onOpenChange: (open: boolean) => void; onCreated: (id: string) => void }) {
  const place = useCloudPlace()
  const [name, setName] = useState('')
  const { run, pending } = usePending()
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!name.trim() || !place) return
    void run(async () => {
      const org = await place.home.actions.cloudCreateOrg(name.trim())
      setName('')
      onOpenChange(false)
      onCreated(org.id)
    })
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form onSubmit={submit} className="flex flex-col">
          <DialogHeader className="gap-2">
            <DialogTitle className="text-sm font-medium">Create organization</DialogTitle>
            <DialogDescription className="text-sm leading-5">Connect your Boat account to run workers in this organization.</DialogDescription>
          </DialogHeader>
          <div data-slot="dialog-body" className="flex flex-col gap-2">
            <Input aria-label="Organization name" autoFocus placeholder="Acme" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
          </div>
          <DialogFooter>
            <DialogClose render={<Button type="button" variant="outline" size="sm" />}>Cancel</DialogClose>
            <Button type="submit" size="sm" disabled={pending || !name.trim()}>
              Create
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
