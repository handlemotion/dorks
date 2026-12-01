import { useState, type ReactNode } from 'react'
import { SettingsDialogHeader } from './kit/dialog'
import { useNavigate } from '@tanstack/react-router'
import { ChevronDownIcon } from 'lucide-react'
import { type CloudMember, type CloudOrg, type CloudOrgDetail } from '@dorks/client'
import { useStoreValue } from '@dorks/client/react'
import { toast } from 'sonner'
import { Button } from '@dorks/ui/button'
import { Field, FieldLabel } from '@dorks/ui/field'
import { Input } from '@dorks/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@dorks/ui/select'
import { Dialog, DialogClose, DialogContent, DialogFooter } from '@dorks/ui/dialog'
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
import { CLOUD_WORKSPACE, HOME_WORKSPACE, machinesOf } from '../../lib/place'
import { usePending } from '../../lib/pending'
import { isTeamOrg, orgName, useCloudPlace, type CloudPlace } from '../CloudPlace'
import { SettingsEmptyState } from './kit/empty'
import { CreateOrgDialog, OrgMark } from '../OrgSwitcher'
import { isAdminRole } from './access'
import { moveTargets, MoveIntoTeam, showsWhereItRuns, WhereItRuns } from './MoveToCloud'
import { PictureRow } from './kit/picture'
import { GithubInstallations } from './GithubInstallations'
import { useSettingsWhere } from './pages'
import { PersonAvatar } from '../Teammates'
import {
  SettingsAddRow,
  SettingsButtonRow,
  SettingsDialog,
  SettingsGroup,
  SettingsInputRow,
  SettingsPageSkeleton,
  SettingsRow,
  SettingsSection,
  SettingsSections,
  SettingsSkeletonGroup,
  SettingsStatus,
  SettingsValueRow,
  useSettingsForm,
} from './kit'

// Settings › Organization: the Dorks Cloud org you work in now (the sidebar switcher's), through Better Auth's organization endpoints
// on the relay (the local server forwards them with your session). Its name, logo and plan (owners rename it, change its logo and
// its plan is on Billing), where it runs, its members (admins invite, change roles, remove and cancel invitations), and leaving or deleting it.
// A personal org has only you. In the cloud, its GitHub app installations are here too.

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
      <SettingsEmptyState figure="settle" title="Not signed in to Dorks Cloud" description="Organizations share chats and servers with the people in them.">
        <Button size="sm" variant="outline" onClick={() => void navigate({ to: '/settings/$page', params: { page: 'account' } })}>
          Sign in
        </Button>
      </SettingsEmptyState>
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
  const cloud = useSettingsWhere() === 'cloud'
  return (
    <SettingsSections>
      <About place={place} org={org} owner={role === 'owner'} leave={!org.personal && <LeaveRows place={place} org={org} owner={role === 'owner'} />} />
      {org.cloudAvailable && <Workspaces place={place} org={org} admin={admin} />}
      {showsWhereItRuns(org, serverOrg) && <WhereItRuns place={place} org={org} admin={admin} />}
      {targets.length > 0 && <MoveIntoTeam place={place} targets={targets} />}
      {/* The Dorks Agents app is the cloud org's GitHub; on a computer it is the GitHub CLI's login, on Connections. */}
      {cloud && <GithubInstallations />}
      {/* Inviting and managing teammates come with Teams. */}
      {isTeamOrg(org) && <Members place={place} org={org} detail={detail} meId={me.id} myRole={role} admin={admin} />}
    </SettingsSections>
  )
}

function Workspaces({ place, org, admin }: { place: CloudPlace; org: CloudOrg; admin: boolean }) {
  const { home, machines } = machinesOf(org, place.thisMacId)
  const target = place.target
  return (
    <SettingsSection title="Workspaces">
      <SettingsGroup>
        {target.kind === 'cloud' ? (
          <SettingsValueRow label="Dorks Cloud" description="Runs on your Boat account." value="Current workspace" />
        ) : (
          <SettingsButtonRow label="Dorks Cloud" description="Runs on your Boat account." actionLabel="Switch" onAction={() => place.chooseMachine(CLOUD_WORKSPACE)} />
        )}
        {home &&
          (target.kind === 'home' ? (
            <SettingsValueRow label="This Mac" value="Current workspace" />
          ) : (
            <SettingsButtonRow label="This Mac" actionLabel="Switch" onAction={() => place.chooseMachine(HOME_WORKSPACE)} />
          ))}
        {machines.map((mac) =>
          target.kind === 'remote' && target.server.id === mac.id ? (
            <SettingsValueRow key={mac.id} label={mac.name} value="Current workspace" />
          ) : (
            <SettingsButtonRow
              key={mac.id}
              label={mac.name}
              description={mac.online ? undefined : 'Offline'}
              actionLabel="Switch"
              disabled={!mac.online}
              onAction={() => place.chooseMachine(mac.id)}
            />
          ),
        )}
        {admin && <PairMacRow place={place} org={org} />}
      </SettingsGroup>
    </SettingsSection>
  )
}

function PairMacRow({ place, org }: { place: CloudPlace; org: CloudOrg }) {
  const phone = useStoreValue(place.home.phone()).data
  const { run, pending, error } = usePending()
  if (!phone) return null
  if (phone.paired) return <SettingsRow label="Add a Mac" description="Open this organization on the Mac you want to pair." />
  return (
    <SettingsButtonRow
      label="Pair This Mac"
      description={error ?? (org.plan === 'teams' ? 'Organization members can access sessions on a paired Mac.' : 'Use this Mac for local sessions in this organization.')}
      actionLabel={pending ? 'Pairing…' : 'Pair Mac'}
      disabled={pending || !!phone.pairing}
      onAction={() => void run(() => place.home.actions.cloudPairMac(org.id))}
    />
  )
}

/** Its name and logo: an owner edits them (the name is saved from the bottom-right toast). Its plan is on Settings › Billing. */
function About({ place, org, owner, leave }: { place: CloudPlace; org: CloudOrg; owner: boolean; leave?: ReactNode }) {
  const [name, setName] = useState(org.name)
  const editable = owner && !org.personal
  useSettingsForm('organization-name', {
    dirty: editable && name.trim() !== org.name,
    valid: !!name.trim(),
    save: () => place.home.actions.cloudOrgAction('update', { organizationId: org.id, data: { name: name.trim() } }),
    reset: () => setName(org.name),
  })
  if (!editable)
    return (
      <SettingsSection title="Organization">
        <SettingsGroup>
          <SettingsRow
            label={<NameWithMark org={org} place={place} />}
            description={org.personal ? 'Just you. An organization shares chats and automations with others' : roleLabel(org.role ?? 'member')}
            control={org.personal && <CreateOrg />}
          />
          {leave}
        </SettingsGroup>
      </SettingsSection>
    )
  return (
    <SettingsSection title="Organization">
      <SettingsGroup label="organization">
        <PictureRow
          label="Logo"
          shape="square"
          image={org.logo}
          fallback={org.name.trim().charAt(0).toUpperCase() || '·'}
          onUpload={(p) => place.home.actions.cloudSetOrgLogo(org.id, p)}
          onRemove={() => place.home.actions.cloudSetOrgLogo(org.id, null)}
        />
        <SettingsInputRow id="org-name" label="Name" aria-label="organization name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
        {leave}
      </SettingsGroup>
    </SettingsSection>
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

/** A new organization, from the personal one: it opens on its own Organization page. */
function CreateOrg() {
  const [creating, setCreating] = useState(false)
  const place = useCloudPlace()!
  const navigate = useNavigate()
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setCreating(true)}>
        Create organization
      </Button>
      <CreateOrgDialog
        open={creating}
        onOpenChange={setCreating}
        onCreated={(id) => {
          place.chooseOrg(id)
          void navigate({ to: '/settings/$page', params: { page: 'organization' }, replace: true })
        }}
      />
    </>
  )
}

/** Who is in it, with their roles (an admin changes them), invitations still waiting, and Invite for an admin. */
function Members({ place, org, detail, meId, myRole, admin }: { place: CloudPlace; org: CloudOrg; detail: CloudOrgDetail | undefined; meId: string; myRole: string; admin: boolean }) {
  const { run, error } = usePending()
  const cancel = usePending()
  const [inviting, setInviting] = useState(false)
  const members = detail?.members ?? []
  const waiting = (detail?.invitations ?? []).filter((i) => i.status === 'pending')
  // An admin manages members and admins; only an owner touches an owner.
  const canManage = (m: CloudMember) => m.userId !== meId && isAdminRole(myRole) && (strongest(m.role) !== 'owner' || myRole === 'owner')
  return (
    <SettingsSection title="Members" count={members.length || undefined}>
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
          {/* Invitations still waiting sit with the members they will be, then Invite. */}
          {waiting.map((i) => (
            <SettingsRow
              key={i.id}
              label={i.email}
              description={`${roleLabel(i.role)} · invited, expires ${new Date(i.expiresAt).toLocaleDateString()}`}
              control={
                admin && (
                  <Button size="sm" variant="outline" disabled={cancel.pending} onClick={() => void cancel.run(() => place.home.actions.cloudOrgAction('cancel-invitation', { invitationId: i.id }))}>
                    Revoke
                  </Button>
                )
              }
            />
          ))}
          {admin && <SettingsAddRow label="Invite someone" onClick={() => setInviting(true)} />}
        </SettingsGroup>
      )}
      <SettingsStatus error={error || cancel.error} />
      {admin && <InviteDialog place={place} org={org} open={inviting} onOpenChange={setInviting} />}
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

function InviteDialog({ place, org, open, onOpenChange }: { place: CloudPlace; org: CloudOrg; open: boolean; onOpenChange: (open: boolean) => void }) {
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<'member' | 'admin'>('member')
  const { run, pending, error, setError } = usePending()
  return (
    <SettingsDialog
      open={open}
      onOpenChange={(o) => (onOpenChange(o), setError(''))}
      title={`Invite to ${org.name}`}
      description="They get an email with a link to join."
      submitLabel="Invite"
      disabled={!/^[^\s@]+@[^\s@]+$/.test(email.trim())}
      pending={pending}
      error={error}
      onSubmit={() =>
        void run(async () => {
          await place.home.actions.cloudOrgAction('invite-member', { organizationId: org.id, email: email.trim(), role })
          setEmail('')
          onOpenChange(false)
          toast.success(`Invited ${email.trim()}`)
        })
      }
    >
      <Field>
        <FieldLabel htmlFor="invite-email">Email</FieldLabel>
        <Input id="invite-email" aria-label="invite email" type="email" placeholder="name@example.com" value={email} onChange={(e) => setEmail(e.target.value)} />
      </Field>
      <Field>
        <FieldLabel htmlFor="invite-role">Role</FieldLabel>
        <Select items={ROLES} value={role} onValueChange={(v) => v && setRole(v as 'member' | 'admin')}>
          <SelectTrigger id="invite-role" aria-label="Role" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {ROLES.map((r) => (
              <SelectItem key={r.value} value={r.value}>
                {r.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
    </SettingsDialog>
  )
}

/** Leaving and (for its owner) deleting: rows at the end of the Organization group, no section of their own. */
function LeaveRows({ place, org, owner }: { place: CloudPlace; org: CloudOrg; owner: boolean }) {
  const navigate = useNavigate()
  const [deleting, setDeleting] = useState(false)
  const { run, pending, error } = usePending()
  const gone = () => {
    place.chooseOrg(null)
    void navigate({ to: '/dorks', search: {} })
  }
  return (
    <>
      <SettingsRow
        label="Leave organization"
        control={
          <Button size="sm" variant="destructive" disabled={pending} onClick={() => void run(async () => (await place.home.actions.cloudOrgAction('leave', { organizationId: org.id }), gone()))}>
            Leave
          </Button>
        }
      />
      {owner && (
        <SettingsRow
          label="Delete organization"
          control={
            <Button size="sm" variant="destructive" disabled={pending} onClick={() => setDeleting(true)}>
              Delete
            </Button>
          }
        />
      )}
      {error && <SettingsRow label={<span className="text-destructive">{error}</span>} />}
      <Dialog open={deleting} onOpenChange={setDeleting}>
        <DialogContent>
          <SettingsDialogHeader title={<>Delete {org.name}?</>} description="Everyone loses access, and its hosted server stops. This cannot be undone." />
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
    </>
  )
}
