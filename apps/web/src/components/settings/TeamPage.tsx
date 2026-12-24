import { useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { MailIcon, ShieldCheckIcon, Trash2Icon, UsersIcon } from '@dorks/ui/icons'
import { type CloudMember, type CloudOrg, type CloudOrgDetail } from '@dorks/client'
import { useStoreValue } from '@dorks/client/react'
import { toast } from 'sonner'
import { Button } from '@dorks/ui/button'
import { Field, FieldLabel } from '@dorks/ui/field'
import { Input } from '@dorks/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@dorks/ui/select'
import { Dialog, DialogClose, DialogContent, DialogFooter } from '@dorks/ui/dialog'
import { usePending } from '../../lib/pending'
import { isTeamOrg, orgName, useCloudPlace, type CloudPlace } from '../CloudPlace'
import { SettingsEmptyState } from './kit/empty'
import { SettingsDialogHeader } from './kit/dialog'
import { CreateOrgDialog } from '../OrgSwitcher'
import { isAdminRole } from './access'
import { GithubInstallations } from './GithubInstallations'
import { useSettingsWhere } from './pages'
import { initials } from '../Teammates'
import {
  SettingsActionRow,
  SettingsAddRow,
  SettingsButton,
  SettingsButtonRow,
  SettingsDialog,
  SettingsGroup,
  SettingsLoadingGroup,
  SettingsPageLoading,
  SettingsProfileRow,
  SettingsRowMenu,
  SettingsSection,
  SettingsSections,
  type SettingsRowMenuItem,
} from './kit'

// Settings › Organization: large-avatar identity header, GitHub installations, compact big-avatar member rows with 3-dot overflow
// menus, and an isolated danger island for leaving or deleting the organization.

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
      <SettingsEmptyState face="calm" title="Not signed in to Dorks Cloud" description="Organizations share chats and servers with the people in them.">
        <SettingsButton variant="primary" onClick={() => void navigate({ to: '/settings/$page', params: { page: 'account' } })}>
          Sign in
        </SettingsButton>
      </SettingsEmptyState>
    )
  const org = place.org ?? place.personal
  if (!org) return <SettingsPageLoading />
  return <Team key={org.id} place={place} org={org} />
}

function Team({ place, org }: { place: CloudPlace; org: CloudOrg }) {
  const detail = useStoreValue(place.home.cloudOrg(org.id)).data
  const me = place.cloud!.user!
  const role = strongest(org.role)
  const admin = isAdminRole(role)
  const cloud = useSettingsWhere() === 'cloud'
  return (
    <SettingsSections>
      <About place={place} org={org} owner={role === 'owner'} />
      {cloud && <GithubInstallations />}
      {isTeamOrg(org) && <Members place={place} org={org} detail={detail} meId={me.id} myRole={role} admin={admin} />}
      {!org.personal && <DangerZone place={place} org={org} owner={role === 'owner'} />}
    </SettingsSections>
  )
}

/** Top untitled organization identity island: big 48px logo/avatar on the left, Edit name dialog for owners, Create org for personal. */
function About({ place, org, owner }: { place: CloudPlace; org: CloudOrg; owner: boolean }) {
  const [editing, setEditing] = useState(false)
  const [draftName, setDraftName] = useState(org.name)
  const { run, pending } = usePending()
  const editable = owner && !org.personal
  const displayName = orgName(org, place.cloud)
  const trimmed = draftName.trim()
  return (
    <>
      <SettingsGroup label="organization">
        <SettingsProfileRow
          name={displayName}
          subtitle={org.personal ? 'Personal workspace · Just you' : `${roleLabel(org.role ?? 'member')} · Team organization`}
          image={org.personal ? place.cloud?.user?.image : org.logo}
          shape={org.personal ? 'round' : 'square'}
          fallback={initials(displayName)}
          uploadLabel="organization logo"
          onUpload={
            editable
              ? async (p) => {
                  await place.home.actions.cloudSetOrgLogo(org.id, p)
                  toast.success('Logo updated')
                }
              : undefined
          }
          onRemove={
            editable
              ? async () => {
                  await place.home.actions.cloudSetOrgLogo(org.id, null)
                  toast.success('Logo removed')
                }
              : undefined
          }
          control={
            editable ? (
              <SettingsButton
                onClick={() => {
                  setDraftName(org.name)
                  setEditing(true)
                }}
              >
                Edit
              </SettingsButton>
            ) : org.personal ? (
              <CreateOrg />
            ) : undefined
          }
        />
      </SettingsGroup>
      {editable && (
        <SettingsDialog
          open={editing}
          onOpenChange={setEditing}
          title="Edit organization"
          description="Shown in the workspace switcher and invitations."
          submitLabel={pending ? 'Saving…' : 'Save'}
          disabled={!trimmed || trimmed === org.name}
          pending={pending}
          onSubmit={() =>
            void run(async () => {
              await place.home.actions.cloudOrgAction('update', { organizationId: org.id, data: { name: trimmed } })
              setEditing(false)
              toast.success('Organization renamed')
            })
          }
        >
          <Field>
            <FieldLabel htmlFor="org-name">Name</FieldLabel>
            <Input id="org-name" aria-label="organization name" value={draftName} maxLength={80} autoFocus onChange={(e) => setDraftName(e.target.value)} />
          </Field>
        </SettingsDialog>
      )}
    </>
  )
}

/** A new organization, from the personal one: it opens on its own Organization page. */
function CreateOrg() {
  const [creating, setCreating] = useState(false)
  const place = useCloudPlace()!
  const navigate = useNavigate()
  return (
    <>
      <SettingsButton onClick={() => setCreating(true)}>Create organization</SettingsButton>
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

/** Team members rendered as compact big-avatar user rows (40px left avatar) with 3-dot icon menus, plus pending invitations. */
function Members({ place, org, detail, meId, myRole, admin }: { place: CloudPlace; org: CloudOrg; detail: CloudOrgDetail | undefined; meId: string; myRole: string; admin: boolean }) {
  const { run } = usePending()
  const cancel = usePending()
  const [inviting, setInviting] = useState(false)
  const members = detail?.members ?? []
  const waiting = (detail?.invitations ?? []).filter((i) => i.status === 'pending')
  const canManage = (m: CloudMember) => m.userId !== meId && isAdminRole(myRole) && (strongest(m.role) !== 'owner' || myRole === 'owner')

  const memberMenuItems = (m: CloudMember): SettingsRowMenuItem[] => {
    const roles = myRole === 'owner' ? [...ROLES, { value: 'owner', label: 'Owner' }] : ROLES
    const current = strongest(m.role)
    return [
      ...roles
        .filter((r) => r.value !== current)
        .map((r) => ({
          label: `Make ${r.label.toLowerCase()}`,
          icon: r.value === 'member' ? <UsersIcon /> : <ShieldCheckIcon />,
          onSelect: () => void run(() => place.home.actions.cloudOrgAction('update-member-role', { organizationId: org.id, memberId: m.id, role: r.value })),
        })),
      { type: 'separator' },
      {
        label: 'Remove from organization',
        icon: <Trash2Icon />,
        tone: 'danger',
        onSelect: () => void run(() => place.home.actions.cloudOrgAction('remove-member', { organizationId: org.id, memberIdOrEmail: m.id })),
      },
    ]
  }

  return (
    <SettingsSection title="Members" count={members.length || undefined}>
      {!detail ? (
        <SettingsLoadingGroup rows={3} />
      ) : (
        <SettingsGroup label="members">
          {members.map((m) => {
            const label = m.user.name || m.user.email
            return (
              <SettingsProfileRow
                key={m.id}
                size="compact"
                image={m.user.image}
                fallback={initials(label)}
                name={m.userId === meId ? `${label} (you)` : label}
                subtitle={m.user.email}
                badge={roleLabel(m.role)}
                control={canManage(m) ? <SettingsRowMenu ariaLabel={`Options for ${label}`} items={memberMenuItems(m)} /> : undefined}
              />
            )
          })}
          {waiting.map((i) => (
            <SettingsActionRow
              key={i.id}
              icon={MailIcon}
              status="signing_in"
              statusLabel="Invitation pending"
              label={i.email}
              description={`${roleLabel(i.role)} · Invited · Expires ${new Date(i.expiresAt).toLocaleDateString()}`}
              actionLabel={admin ? 'Revoke' : undefined}
              actionDisabled={cancel.pending}
              onAction={admin ? () => void cancel.run(() => place.home.actions.cloudOrgAction('cancel-invitation', { invitationId: i.id })) : undefined}
            />
          ))}
          {admin && <SettingsAddRow label="Invite someone" onClick={() => setInviting(true)} />}
        </SettingsGroup>
      )}
      {admin && <InviteDialog place={place} org={org} open={inviting} onOpenChange={setInviting} />}
    </SettingsSection>
  )
}

function InviteDialog({ place, org, open, onOpenChange }: { place: CloudPlace; org: CloudOrg; open: boolean; onOpenChange: (open: boolean) => void }) {
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<'member' | 'admin'>('member')
  const { run, pending } = usePending()
  return (
    <SettingsDialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Invite to ${org.name}`}
      description="They get an email with a link to join."
      submitLabel="Invite"
      disabled={!/^[^\s@]+@[^\s@]+$/.test(email.trim())}
      pending={pending}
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

/** Isolated danger zone at the bottom of the Organization page. */
function DangerZone({ place, org, owner }: { place: CloudPlace; org: CloudOrg; owner: boolean }) {
  const navigate = useNavigate()
  const [deleting, setDeleting] = useState(false)
  const { run, pending } = usePending()
  const gone = () => {
    place.chooseOrg(null)
    void navigate({ to: '/dorks', search: {} })
  }
  return (
    <SettingsSection title="Danger zone" /* settings-kit: allow: isolated danger island at bottom of page */>
      <SettingsGroup label="danger zone">
        <SettingsButtonRow
          label="Leave organization"
          actionLabel="Leave"
          variant="danger"
          disabled={pending}
          onAction={() => void run(async () => (await place.home.actions.cloudOrgAction('leave', { organizationId: org.id }), gone()))}
        />
        {owner && <SettingsButtonRow label="Delete organization" actionLabel="Delete" variant="danger" disabled={pending} onAction={() => setDeleting(true)} />}
      </SettingsGroup>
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
    </SettingsSection>
  )
}
