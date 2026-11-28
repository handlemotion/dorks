import { useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { ChevronDownIcon } from 'lucide-react'
import { ApiError, type CloudMember, type CloudOrg, type CloudOrgDetail } from '@dorks/client'
import { useStoreValue } from '@dorks/client/react'
import { PLAN_NAMES, PLAN_SUMMARIES } from '@dorks/shared'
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
import { usePending } from '../../lib/pending'
import { openExternal } from '../../lib/desktop'
import { isTeamOrg, orgName, useCloudPlace, type CloudPlace } from '../CloudPlace'
import { EmptyState } from '../EmptyState'
import { CreateOrgDialog, OrgMark } from '../OrgSwitcher'
import { isAdminRole } from './access'
import { moveTargets, MoveIntoTeam, showsWhereItRuns, WhereItRuns } from './MoveToCloud'
import { PictureRow } from './PictureRow'
import { PersonAvatar } from '../Teammates'
import {
  SettingsGroup,
  SettingsGroupFooter,
  SettingsInputRow,
  SettingsPageSkeleton,
  SettingsRow,
  SettingsSection,
  SettingsSections,
  SettingsSelectRow,
  SettingsSkeletonGroup,
  SettingsStatus,
} from './kit'

// Settings › Organization: the Dorks Cloud org you work in now (the sidebar switcher's), through Better Auth's organization endpoints
// on the relay (the local server forwards them with your session). Its name, logo and plan (owners rename it, change its logo and
// manage billing), where it runs, its members (admins invite, change roles, remove and cancel invitations), and leaving or deleting it.
// A personal org has only you. Its GitHub connection is on Connections.

const ROLES = [
  { value: 'member', label: 'Member' },
  { value: 'admin', label: 'Admin' },
] as const

/** The strongest of a comma list of roles. */
const strongest = (role: string | null | undefined) => {
  const roles = (role ?? '').split(',').map((r) => r.trim())
  return roles.includes('owner') ? 'owner' : roles.includes('admin') ? 'admin' : 'member'
}
const roleLabel = (role: string) => strongest(role).replace(/^./, (c) => c.toUpperCase())

export function TeamPage() {
  const place = useCloudPlace()
  const navigate = useNavigate()
  if (!place?.cloud?.user)
    return (
      <EmptyState figure="cabinet" title="Not signed in to Dorks Cloud" description="Organizations share chats and servers with the people in them.">
        <Button size="sm" variant="outline" onClick={() => void navigate({ to: '/settings/$page', params: { page: 'account' } })}>
          Sign in
        </Button>
      </EmptyState>
    )
  const org = place.org ?? place.personal
  if (!org) return <SettingsPageSkeleton />
  return <Team key={org.id} place={place} org={org} />
}

function Team({ place, org }: { place: CloudPlace; org: CloudOrg }) {
  const detail = useStoreValue(place.home.cloudOrg(org.id)).data
  // The org this computer's server belongs to: only that one can move from here to the cloud.
  const serverOrg = useStoreValue(place.home.me()).data?.serverOrg
  const me = place.cloud!.user!
  const role = strongest(org.role)
  const admin = isAdminRole(role)
  const targets = moveTargets(place, org, serverOrg)
  return (
    <SettingsSections>
      <About place={place} org={org} owner={role === 'owner'} />
      {showsWhereItRuns(org, serverOrg) && <WhereItRuns place={place} org={org} admin={admin} />}
      {targets.length > 0 && <MoveIntoTeam place={place} targets={targets} />}
      {/* Members, roles, invitations and leaving are team things (isTeamOrg): a personal org has only you. */}
      {isTeamOrg(org) ? <Members place={place} org={org} detail={detail} meId={me.id} myRole={role} admin={admin} /> : <Personal />}
      {isTeamOrg(org) && <Leave place={place} org={org} owner={role === 'owner'} />}
    </SettingsSections>
  )
}

/** Its name and logo (an owner edits them), and its plan, with Manage billing for the owner of a paid one. */
function About({ place, org, owner }: { place: CloudPlace; org: CloudOrg; owner: boolean }) {
  const [name, setName] = useState(org.name)
  const [saved, setSaved] = useState(false)
  const { run, pending, error } = usePending()
  // The personal org is always yours, on Dorks Free unless it pays for more.
  const id = org.plan ?? 'local'
  const plan = <PlanRow org={org} owner={owner} summary={PLAN_SUMMARIES[id]} name={PLAN_NAMES[id]} />
  if (!owner || org.personal)
    return (
      <SettingsSection title="Organization">
        <SettingsGroup>
          <SettingsRow label={<NameWithMark org={org} place={place} />} />
          {plan}
        </SettingsGroup>
      </SettingsSection>
    )
  return (
    <SettingsSection title="Organization">
      <SettingsGroup
        label="organization"
        onSubmit={() => {
          setSaved(false)
          void run(async () => {
            await place.home.actions.cloudOrgAction('update', { organizationId: org.id, data: { name: name.trim() } })
            setSaved(true)
          })
        }}
      >
        <PictureRow
          label="Logo"
          shape="square"
          image={org.logo}
          fallback={org.name.trim().charAt(0).toUpperCase() || '·'}
          onUpload={(p) => place.home.actions.cloudSetOrgLogo(org.id, p)}
          onRemove={() => place.home.actions.cloudSetOrgLogo(org.id, null)}
        />
        <SettingsInputRow
          id="org-name"
          label="Name"
          aria-label="organization name"
          value={name}
          maxLength={80}
          onChange={(e) => setName(e.target.value)}
          trailing={
            <Button type="submit" size="sm" variant="outline" disabled={pending || !name.trim() || name.trim() === org.name}>
              Save
            </Button>
          }
        />
        {plan}
      </SettingsGroup>
      <SettingsStatus saved={saved} error={error} />
    </SettingsSection>
  )
}

/**
 * The plan, and for the owner of a paid org the way to Stripe's customer portal: payment method, invoices, switching monthly and
 * yearly, cancelling. A subscription to the retired Dorks Cloud plan reads as Teams and is managed here too.
 */
function PlanRow({ org, owner, name, summary }: { org: CloudOrg; owner: boolean; name: string; summary: string }) {
  const place = useCloudPlace()!
  const { run, pending, error } = usePending()
  const billing = owner && org.plan === 'teams'
  const open = () =>
    void run(async () => {
      try {
        openExternal((await place.home.api.cloudBillingPortal(org.id)).url)
      } catch (e) {
        // Dorks Cloud's billing codes are not the app's, so its answer can read as a bare status: say it plainly.
        const status = e instanceof ApiError ? e.status : 0
        if (status === 403) throw new Error("Only the organization's owner can change its billing.")
        if (status === 503) throw new Error('Billing is not available right now. Try again later.')
        throw e
      }
    })
  return (
    <SettingsRow
      label={name}
      description={error ? <span className="text-destructive">{error}</span> : summary}
      control={
        billing && (
          <Button type="button" size="sm" variant="outline" disabled={pending} onClick={open}>
            {pending ? 'Opening…' : 'Manage billing'}
          </Button>
        )
      }
    />
  )
}

function NameWithMark({ org, place }: { org: CloudOrg; place: CloudPlace }) {
  return (
    <span className="inline-flex items-center gap-2">
      <OrgMark org={org} />
      {orgName(org, place.cloud)}
    </span>
  )
}

function Personal() {
  const [creating, setCreating] = useState(false)
  const place = useCloudPlace()!
  const navigate = useNavigate()
  return (
    <SettingsSection title="Share with others">
      <SettingsGroup>
        <SettingsRow
          label="Your personal organization"
          description="Create one to share chats and servers"
          control={
            <Button size="sm" variant="outline" onClick={() => setCreating(true)}>
              Create organization
            </Button>
          }
        />
      </SettingsGroup>
      <CreateOrgDialog
        open={creating}
        onOpenChange={setCreating}
        onCreated={(id) => {
          place.chooseOrg(id)
          void navigate({ to: '/settings/$page', params: { page: 'organization' }, replace: true })
        }}
      />
    </SettingsSection>
  )
}

function Members({ place, org, detail, meId, myRole, admin }: { place: CloudPlace; org: CloudOrg; detail: CloudOrgDetail | undefined; meId: string; myRole: string; admin: boolean }) {
  const { run, error } = usePending()
  const members = detail?.members ?? []
  // An admin manages members and admins; only an owner touches an owner.
  const canManage = (m: CloudMember) => m.userId !== meId && isAdminRole(myRole) && (strongest(m.role) !== 'owner' || myRole === 'owner')
  return (
    <SettingsSection title="Members">
      {!detail ? (
        <SettingsSkeletonGroup rows={3} />
      ) : (
        <SettingsGroup label="members">
          {members.map((m) => (
            <SettingsRow
              key={m.id}
              label={
                <span className="inline-flex items-center gap-2">
                  <PersonAvatar person={{ id: m.userId, name: m.user.name || m.user.email }} size="xs" />
                  {m.userId === meId ? `${m.user.name || m.user.email} (you)` : m.user.name || m.user.email}
                </span>
              }
              description={m.user.email}
              control={
                canManage(m) ? (
                  <MemberMenu
                    member={m}
                    owner={myRole === 'owner'}
                    onRole={(role) => void run(() => place.home.actions.cloudOrgAction('update-member-role', { organizationId: org.id, memberId: m.id, role }))}
                    onRemove={() => void run(() => place.home.actions.cloudOrgAction('remove-member', { organizationId: org.id, memberIdOrEmail: m.id }))}
                  />
                ) : (
                  <span className="text-sm text-muted-foreground">{roleLabel(m.role)}</span>
                )
              }
            />
          ))}
        </SettingsGroup>
      )}
      <SettingsStatus error={error} />
      {admin && <Invite place={place} org={org} detail={detail} />}
    </SettingsSection>
  )
}

function MemberMenu({ member, owner, onRole, onRemove }: { member: CloudMember; owner: boolean; onRole: (role: string) => void; onRemove: () => void }) {
  const roles = owner ? [...ROLES, { value: 'owner', label: 'Owner' }] : ROLES
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger render={<Button size="sm" variant="outline" aria-label={`Role of ${member.user.name || member.user.email}`} />}>
        {roleLabel(member.role)}
        <ChevronDownIcon className="text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-48">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Role</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={strongest(member.role)} onValueChange={(v) => onRole(v as string)}>
            {roles.map((r) => (
              <DropdownMenuRadioItem key={r.value} value={r.value} closeOnClick>
                {r.label}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onClick={onRemove}>
          Remove from organization
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function Invite({ place, org, detail }: { place: CloudPlace; org: CloudOrg; detail: CloudOrgDetail | undefined }) {
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<'member' | 'admin'>('member')
  const [sent, setSent] = useState(false)
  const { run, pending, error } = usePending()
  const cancel = usePending()
  const pendingInvites = (detail?.invitations ?? []).filter((i) => i.status === 'pending')
  return (
    <>
      <SettingsGroup
        label="invite"
        onSubmit={() => {
          setSent(false)
          void run(async () => {
            await place.home.actions.cloudOrgAction('invite-member', { organizationId: org.id, email: email.trim(), role })
            setEmail('')
            setSent(true)
          })
        }}
      >
        <SettingsInputRow id="invite-email" label="Invite by email" aria-label="invite email" type="email" placeholder="name@example.com" value={email} onChange={(e) => setEmail(e.target.value)} />
        <SettingsSelectRow label="Role" value={role} options={[...ROLES]} onValueChange={(v) => setRole(v)} />
        <SettingsGroupFooter
          action={
            <Button type="submit" size="sm" disabled={pending || !email.includes('@')}>
              Invite
            </Button>
          }
        >
          They get an email with a link and a code.
        </SettingsGroupFooter>
      </SettingsGroup>
      <SettingsStatus saved={sent} error={error} />
      {pendingInvites.length > 0 && (
        <SettingsGroup label="pending invitations">
          {pendingInvites.map((i) => (
            <SettingsRow
              key={i.id}
              label={i.email}
              description={`${roleLabel(i.role)} · waiting, expires ${new Date(i.expiresAt).toLocaleDateString()}`}
              control={
                <Button size="sm" variant="destructive" disabled={cancel.pending} onClick={() => void cancel.run(() => place.home.actions.cloudOrgAction('cancel-invitation', { invitationId: i.id }))}>
                  Revoke
                </Button>
              }
            />
          ))}
        </SettingsGroup>
      )}
      <SettingsStatus error={cancel.error} />
    </>
  )
}

function Leave({ place, org, owner }: { place: CloudPlace; org: CloudOrg; owner: boolean }) {
  const navigate = useNavigate()
  const [deleting, setDeleting] = useState(false)
  const { run, pending, error } = usePending()
  const gone = () => {
    place.chooseOrg(null)
    void navigate({ to: '/dorks', search: {} })
  }
  return (
    <SettingsSection title="Danger zone">
      <SettingsGroup label="danger zone">
        <SettingsRow
          label="Leave organization"
          description="You lose its chats and servers"
          control={
            <Button size="sm" variant="destructive" disabled={pending} onClick={() => void run(async () => (await place.home.actions.cloudOrgAction('leave', { organizationId: org.id }), gone()))}>
              Leave
            </Button>
          }
        />
        {owner && (
          <SettingsRow
            label="Delete organization"
            description="For everyone in it. This cannot be undone"
            control={
              <Button size="sm" variant="destructive" disabled={pending} onClick={() => setDeleting(true)}>
                Delete
              </Button>
            }
          />
        )}
      </SettingsGroup>
      <SettingsStatus error={error} />
      <Dialog open={deleting} onOpenChange={setDeleting}>
        <DialogContent>
          <DialogHeader className="gap-2">
            <DialogTitle className="text-sm font-medium">Delete {org.name}?</DialogTitle>
            <DialogDescription className="text-sm leading-5">Everyone loses access, and its hosted server stops. This cannot be undone.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose render={<Button variant="outline" size="sm" />}>Cancel</DialogClose>
            <Button
              size="sm"
              variant="destructive"
              disabled={pending}
              onClick={() =>
                void run(async () => {
                  await place.home.actions.cloudOrgAction('delete', { organizationId: org.id })
                  setDeleting(false)
                  gone()
                })
              }
            >
              Delete organization
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </SettingsSection>
  )
}
