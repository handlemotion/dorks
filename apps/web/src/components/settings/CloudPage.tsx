import { useState } from 'react'
import type { CloudSession, CloudUser } from '@dorks/client'
import { useStoreValue } from '@dorks/client/react'
import { useNavigate } from '@tanstack/react-router'
import { GlobeIcon, LaptopIcon, SmartphoneIcon, UsersIcon } from '@dorks/ui/icons'
import { toast } from 'sonner'
import { startCloudSignIn } from '../../lib/cloudSignIn'
import { usePending } from '../../lib/pending'
import { useCloudInvitations, useCloudPlace } from '../CloudPlace'
import { SettingsEmptyState } from './kit/empty'
import { Field, FieldLabel } from '@dorks/ui/field'
import { Input } from '@dorks/ui/input'
import {
  SettingsActionRow,
  SettingsAddRow,
  SettingsButton,
  SettingsButtonRow,
  SettingsDialog,
  SettingsGroup,
  SettingsLoadError,
  SettingsLoadingGroup,
  SettingsPageLoading,
  SettingsProfileRow,
  SettingsSection,
  SettingsSections,
  SettingsValueRow,
  type SettingsIcon,
} from './kit'
import { initials } from '../Teammates'

// Dorks Cloud account: prominent top profile card (large avatar on the left + Sign out), explicit Name edit dialog, invitations,
// and signed-in devices.

export function CloudPage() {
  const place = useCloudPlace()
  if (!place || !place.cloud) return <SettingsPageLoading />
  if (!place.cloud.cloudUrl) return <SettingsEmptyState face="calm" title="Dorks Cloud is off" description="Set DORKS_CLOUD_URL to sign in." />
  return place.cloud.user ? <SignedIn /> : <SignIn />
}

/** Account profile island for General: signed-in identity (with Edit name + Sign out), or a compact Sign in card when signed out. */
export function AccountProfile() {
  const place = useCloudPlace()
  const [opened, setOpened] = useState(false)
  const { run, pending } = usePending()
  if (!place?.cloud?.cloudUrl) return null
  if (place.cloud.user) return <ProfileHeader user={place.cloud.user} />
  return (
    <SettingsGroup label="account">
      <SettingsActionRow
        icon={UsersIcon}
        label="Dorks Cloud"
        description={opened ? 'Finish signing in in your browser.' : 'Sign in for your organizations, phone, and other Macs.'}
        actionLabel={opened ? 'Open again' : 'Sign in'}
        actionVariant="primary"
        actionDisabled={pending}
        onAction={() => void run(async () => (await startCloudSignIn(place.home), setOpened(true)))}
      />
    </SettingsGroup>
  )
}

/** Invitations and signed-in devices for General, shown when signed in to Dorks Cloud. */
export function AccountExtras() {
  const place = useCloudPlace()
  if (!place?.cloud?.cloudUrl || !place.cloud.user) return null
  return (
    <>
      <Invitations />
      <Sessions />
    </>
  )
}

function SignIn() {
  const place = useCloudPlace()!
  const [opened, setOpened] = useState(false)
  const { run, pending } = usePending()
  return (
    <SettingsEmptyState face="calm" title="Not signed in to Dorks Cloud" description={opened ? 'Finish signing in in your browser.' : 'For your organizations, your phone and your other Macs.'}>
      <SettingsButton variant="primary" disabled={pending} onClick={() => void run(async () => (await startCloudSignIn(place.home), setOpened(true)))}>
        {opened ? 'Open again' : 'Sign in'}
      </SettingsButton>
    </SettingsEmptyState>
  )
}

function SignedIn() {
  const place = useCloudPlace()!
  const user = place.cloud!.user!
  return (
    <SettingsSections>
      <ProfileHeader user={user} />
      <AccountDetails user={user} />
      <Invitations />
      <Sessions />
    </SettingsSections>
  )
}

/** Top untitled identity island: large 48px clickable profile picture on the left, name + email, and Edit + Sign out on the right. */
function ProfileHeader({ user }: { user: CloudUser }) {
  const place = useCloudPlace()!
  const actions = place.home.actions
  const [editingName, setEditingName] = useState(false)
  const [draftName, setDraftName] = useState(user.name)
  const { run, pending } = usePending()
  const trimmed = draftName.trim()
  return (
    <>
      <SettingsGroup label="profile">
        <SettingsProfileRow
          name={user.name || user.email}
          subtitle={user.name ? user.email : undefined}
          image={user.image}
          shape="round"
          fallback={initials(user.name || user.email)}
          uploadLabel="profile picture"
          onUpload={async (p) => {
            await actions.cloudSetAvatar(p)
            toast.success('Photo updated')
          }}
          onRemove={async () => {
            await actions.cloudRemoveAvatar()
            toast.success('Photo removed')
          }}
          control={
            <>
              <SettingsButton
                disabled={pending}
                onClick={() => {
                  setDraftName(user.name)
                  setEditingName(true)
                }}
              >
                Edit
              </SettingsButton>
              <SettingsButton
                variant="danger"
                disabled={pending}
                onClick={() =>
                  void run(async () => {
                    place.chooseOrg(null)
                    await actions.cloudSignOut()
                  })
                }
              >
                Sign out
              </SettingsButton>
            </>
          }
        />
      </SettingsGroup>
      <SettingsDialog
        open={editingName}
        onOpenChange={setEditingName}
        title="Edit name"
        description="Shown on your messages, in presence, and in the workspace switcher."
        submitLabel={pending ? 'Saving…' : 'Save'}
        disabled={!trimmed || trimmed === user.name}
        pending={pending}
        onSubmit={() =>
          void run(async () => {
            await actions.cloudRename(trimmed)
            setEditingName(false)
            toast.success('Name updated')
          })
        }
      >
        <Field>
          <FieldLabel htmlFor="account-name">Name</FieldLabel>
          <Input id="account-name" aria-label="your name" value={draftName} maxLength={80} autoComplete="name" autoFocus onChange={(e) => setDraftName(e.target.value)} />
        </Field>
      </SettingsDialog>
    </>
  )
}

/** Editable account facts: Name (via explicit SettingsDialog, no raw inline input) and Email. */
function AccountDetails({ user }: { user: CloudUser }) {
  const place = useCloudPlace()!
  const [editingName, setEditingName] = useState(false)
  const [draftName, setDraftName] = useState(user.name)
  const { run, pending } = usePending()
  const trimmed = draftName.trim()
  return (
    <SettingsSection title="Account">
      <SettingsGroup label="account details">
        <SettingsValueRow
          label="Name"
          value={user.name}
          onEdit={() => {
            setDraftName(user.name)
            setEditingName(true)
          }}
        />
        <SettingsValueRow label="Email" value={user.email} />
      </SettingsGroup>
      <SettingsDialog
        open={editingName}
        onOpenChange={setEditingName}
        title="Edit name"
        description="Shown on your messages, in presence, and in the workspace switcher."
        submitLabel={pending ? 'Saving…' : 'Save'}
        disabled={!trimmed || trimmed === user.name}
        pending={pending}
        onSubmit={() =>
          void run(async () => {
            await place.home.actions.cloudRename(trimmed)
            setEditingName(false)
            toast.success('Name updated')
          })
        }
      >
        <Field>
          <FieldLabel htmlFor="account-name">Name</FieldLabel>
          <Input id="account-name" aria-label="your name" value={draftName} maxLength={80} autoComplete="name" autoFocus onChange={(e) => setDraftName(e.target.value)} />
        </Field>
      </SettingsDialog>
    </SettingsSection>
  )
}

/** What a session is, from its user agent: this computer's own, the iPhone app, a browser, or another Dorks app. */
export function describeSession(s: Pick<CloudSession, 'userAgent' | 'current'>): string {
  if (s.current) return 'This computer'
  const ua = s.userAgent ?? ''
  if (/CFNetwork|Darwin|Expo|okhttp/i.test(ua) && !/Mozilla/.test(ua)) return 'Dorks on iPhone'
  if (ua.startsWith('Bun/')) return 'Dorks on another computer'
  if (/^(node|undici)/i.test(ua)) return 'A script or API client'
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : null
  const os = /iPhone|iPad/.test(ua) ? 'iOS' : /Mac OS X|Macintosh/.test(ua) ? 'macOS' : /Windows/.test(ua) ? 'Windows' : /Android/.test(ua) ? 'Android' : /Linux/.test(ua) ? 'Linux' : null
  if (browser) return os ? `${browser} on ${os}` : browser
  return 'Unknown device'
}

function sessionIcon(s: Pick<CloudSession, 'userAgent' | 'current'>): SettingsIcon {
  if (s.current) return LaptopIcon
  const ua = s.userAgent ?? ''
  if (/iPhone|iPad|Android|CFNetwork|Expo|okhttp/i.test(ua)) return SmartphoneIcon
  if (/Chrome|Safari|Firefox|Edg\//.test(ua)) return GlobeIcon
  return LaptopIcon
}

const ago = (iso: string) => {
  const t = Date.parse(iso)
  if (!t) return ''
  const m = Math.max(0, Math.round((Date.now() - t) / 60_000))
  return m < 1 ? 'Active now' : m < 60 ? `Active ${m}m ago` : m < 48 * 60 ? `Active ${Math.round(m / 60)}h ago` : `Active ${Math.round(m / 1440)}d ago`
}

/** Where the account is signed in: sign one out, or all but this computer. */
function Sessions() {
  const place = useCloudPlace()!
  const actions = place.home.actions
  const account = useStoreValue(place.home.cloudAccount())
  const sessions = account.data?.sessions ?? []
  const others = sessions.filter((s) => !s.current)
  const { run, pending } = usePending()
  return (
    <SettingsSection title="Devices">
      {!account.data && !account.error ? (
        <SettingsLoadingGroup rows={2} />
      ) : (
        <SettingsGroup label="sessions">
          {!account.data && <SettingsLoadError what="your devices" />}
          {sessions.map((s) => (
            <SettingsActionRow
              key={s.id}
              icon={sessionIcon(s)}
              status={s.current ? 'online' : 'idle'}
              statusLabel={s.current ? 'Online' : 'Signed in'}
              label={s.current ? 'This computer' : describeSession(s)}
              description={[s.current ? 'Active now' : ago(s.updatedAt), s.ipAddress].filter(Boolean).join(' · ')}
              actionLabel={s.current ? undefined : 'Sign out'}
              actionAriaLabel={s.current ? undefined : `Sign out ${describeSession(s)}`}
              actionDisabled={pending}
              onAction={s.current ? undefined : () => void run(() => actions.cloudSignOutSession(s.id))}
            />
          ))}
          {others.length > 1 && (
            <SettingsButtonRow label="Every other device" actionLabel="Sign out all" variant="outline" disabled={pending} onAction={() => void run(() => actions.cloudSignOutOthers())} />
          )}
        </SettingsGroup>
      )}
    </SettingsSection>
  )
}

/** Invitations waiting for you (join, then work in the org), and the code from an invitation email for one that is not listed. */
function Invitations() {
  const place = useCloudPlace()!
  const navigate = useNavigate()
  const invitations = useCloudInvitations()
  const [entering, setEntering] = useState(false)
  const [code, setCode] = useState('')
  const { run, pending } = usePending()
  const answer = (id: string, orgId: string, accept: boolean) =>
    void run(async () => {
      await place.home.actions.cloudOrgAction(accept ? 'accept-invitation' : 'reject-invitation', { invitationId: id })
      if (!accept) return
      place.chooseOrg(orgId)
      void navigate({ to: '/dorks', search: {} })
    })
  return (
    <SettingsSection title="Invitations">
      <SettingsGroup label="invitations">
        {invitations.map((i) => (
          <SettingsActionRow
            key={i.id}
            icon={UsersIcon}
            label={i.organizationName ?? 'An organization'}
            description={`${i.inviterEmail ? `From ${i.inviterEmail} · ` : ''}${i.role}`}
            trailing={
              <>
                <SettingsButton disabled={pending} onClick={() => answer(i.id, i.organizationId, false)}>
                  Decline
                </SettingsButton>
                <SettingsButton variant="primary" disabled={pending} onClick={() => answer(i.id, i.organizationId, true)}>
                  Join
                </SettingsButton>
              </>
            }
          />
        ))}
        <SettingsAddRow label="Enter an invitation code" onClick={() => setEntering(true)} />
      </SettingsGroup>
      <SettingsDialog
        open={entering}
        onOpenChange={setEntering}
        title="Open an invitation"
        description="Paste the code from the invitation email."
        submitLabel="Open"
        disabled={!code.trim()}
        onSubmit={() => void navigate({ to: '/invite/$id', params: { id: code.trim() } })}
      >
        <Field>
          <FieldLabel htmlFor="invite-code">Invitation code</FieldLabel>
          <Input id="invite-code" aria-label="invitation code" autoComplete="off" value={code} onChange={(e) => setCode(e.target.value)} />
        </Field>
      </SettingsDialog>
    </SettingsSection>
  )
}
