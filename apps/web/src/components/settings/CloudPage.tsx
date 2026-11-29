import { useState } from 'react'
import type { CloudSession, CloudUser } from '@dorks/client'
import { useStoreValue } from '@dorks/client/react'
import { useNavigate } from '@tanstack/react-router'
import { Button } from '@dorks/ui/button'
import { startCloudSignIn } from '../../lib/cloudSignIn'
import { usePending } from '../../lib/pending'
import { useCloudInvitations, useCloudPlace } from '../CloudPlace'
import { EmptyState } from '../EmptyState'
import { Field, FieldLabel } from '@dorks/ui/field'
import { Input } from '@dorks/ui/input'
import {
  SettingsDialog,
  SettingsGroup,
  SettingsInputRow,
  SettingsLoadError,
  SettingsPageSkeleton,
  SettingsRow,
  SettingsSection,
  SettingsSections,
  SettingsSkeletonGroup,
  SettingsStatus,
  SettingsValueRow,
  useSettingsForm,
} from './kit'
import { PictureRow } from './PictureRow'
import { initials } from '../Teammates'

// Dorks Cloud (docs/mobile.md, "Desktop: Dorks Cloud"): sign this app in with the account the phone uses, in the browser. The
// session is kept by this Mac's server (encrypted), which then lists the account's organizations for the sidebar's switcher and
// reaches their servers through the relay. Signed in, the profile is edited here (name, picture) and the account's sessions are listed
// and signed out: the browser is only for signing in and onboarding.

export function CloudPage() {
  const place = useCloudPlace()
  if (!place || !place.cloud) return <SettingsPageSkeleton />
  if (!place.cloud.cloudUrl) return <EmptyState figure="relay" title="Dorks Cloud is off" description="Set DORKS_CLOUD_URL to sign in." />
  return place.cloud.user ? <SignedIn /> : <SignIn />
}

function SignIn() {
  const place = useCloudPlace()!
  const [opened, setOpened] = useState(false)
  const { run, pending, error } = usePending()
  return (
    <SettingsSections>
      <SettingsSection title="Dorks Cloud">
        <SettingsGroup>
          <SettingsRow
            label="Dorks Cloud account"
            description={opened ? 'Finish signing in in your browser' : 'For your organizations, your phone and your other Macs'}
            control={
              <Button size="sm" variant={opened ? 'outline' : 'default'} disabled={pending} onClick={() => void run(async () => (await startCloudSignIn(place.home), setOpened(true)))}>
                {opened ? 'Open again' : 'Sign in'}
              </Button>
            }
          />
        </SettingsGroup>
        <SettingsStatus error={error} />
      </SettingsSection>
    </SettingsSections>
  )
}

/**
 * Signed in: who you are (picture, name, email), invitations waiting for you, the devices signed in to the account, and signing this
 * computer out, last. The organizations themselves are the sidebar's switcher and Settings › Organization.
 */
function SignedIn() {
  const place = useCloudPlace()!
  const user = place.cloud!.user!
  return (
    <SettingsSections>
      <Profile user={user} />
      <Invitations />
      <Sessions />
      <SignOut email={user.email} />
    </SettingsSections>
  )
}

/** Your name and picture, as teammates see them on messages, in presence and in the switcher; the name is saved from the header. */
function Profile({ user }: { user: CloudUser }) {
  const place = useCloudPlace()!
  const actions = place.home.actions
  const [name, setName] = useState(user.name)
  useSettingsForm('profile', {
    dirty: name.trim() !== user.name,
    valid: !!name.trim(),
    save: () => actions.cloudRename(name.trim()),
    reset: () => setName(user.name),
  })
  return (
    <SettingsSection title="Profile">
      <SettingsGroup label="profile">
        <PictureRow
          label="Picture"
          shape="round"
          image={user.image}
          fallback={initials(user.name || user.email)}
          onUpload={(p) => actions.cloudSetAvatar(p)}
          onRemove={() => actions.cloudRemoveAvatar()}
        />
        <SettingsInputRow id="account-name" label="Name" aria-label="your name" value={name} maxLength={80} autoComplete="name" onChange={(e) => setName(e.target.value)} />
        <SettingsValueRow label="Email" value={user.email} />
      </SettingsGroup>
    </SettingsSection>
  )
}

/** Signing this computer out of Dorks Cloud: the one red button on the page, at its end. */
function SignOut({ email }: { email: string }) {
  const place = useCloudPlace()!
  const { run, pending, error } = usePending()
  return (
    <SettingsSection title="Sign out">
      <SettingsGroup label="sign out">
        <SettingsRow
          label="Sign out of Dorks Cloud"
          description={`Signed in as ${email} on this computer`}
          control={
            <Button
              size="sm"
              variant="destructive"
              disabled={pending}
              onClick={() =>
                void run(async () => {
                  place.chooseOrg(null)
                  await place.home.actions.cloudSignOut()
                })
              }
            >
              Sign out
            </Button>
          }
        />
      </SettingsGroup>
      <SettingsStatus error={error} />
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

const ago = (iso: string) => {
  const t = Date.parse(iso)
  if (!t) return ''
  const m = Math.max(0, Math.round((Date.now() - t) / 60_000))
  return m < 1 ? 'Active now' : m < 60 ? `Active ${m} min ago` : m < 48 * 60 ? `Active ${Math.round(m / 60)} h ago` : `Active ${Math.round(m / 1440)} days ago`
}

/** Where the account is signed in: sign one out, or all but this computer (this one's is Sign out below). */
function Sessions() {
  const place = useCloudPlace()!
  const actions = place.home.actions
  const account = useStoreValue(place.home.cloudAccount())
  const sessions = account.data?.sessions ?? []
  const others = sessions.filter((s) => !s.current)
  const { run, pending, error } = usePending()
  return (
    <SettingsSection
      title="Devices"
      actions={
        others.length > 1 ? (
          <Button size="sm" variant="outline" disabled={pending} onClick={() => void run(() => actions.cloudSignOutOthers())}>
            Sign out all others
          </Button>
        ) : undefined
      }
    >
      {!account.data && !account.error ? (
        <SettingsSkeletonGroup rows={2} />
      ) : (
        <SettingsGroup label="sessions">
          {!account.data && <SettingsLoadError what="your devices" />}
          {sessions.map((s) => (
            <SettingsRow
              key={s.id}
              label={s.current ? 'This computer' : describeSession(s)}
              description={[s.current ? 'Active now' : ago(s.updatedAt), s.ipAddress].filter(Boolean).join(' · ')}
              control={
                s.current ? null : (
                  <Button size="sm" variant="ghost" disabled={pending} aria-label={`Sign out ${describeSession(s)}`} onClick={() => void run(() => actions.cloudSignOutSession(s.id))}>
                    Sign out
                  </Button>
                )
              }
            />
          ))}
        </SettingsGroup>
      )}
      <SettingsStatus error={error} />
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
  const { run, pending, error } = usePending()
  const answer = (id: string, orgId: string, accept: boolean) =>
    void run(async () => {
      await place.home.actions.cloudOrgAction(accept ? 'accept-invitation' : 'reject-invitation', { invitationId: id })
      if (!accept) return
      place.chooseOrg(orgId)
      void navigate({ to: '/dorks', search: {} })
    })
  return (
    <SettingsSection
      title="Invitations"
      actions={
        <Button type="button" size="sm" variant="outline" onClick={() => setEntering(true)}>
          Enter a code
        </Button>
      }
    >
      <SettingsGroup label="invitations">
        {invitations.map((i) => (
          <SettingsRow
            key={i.id}
            label={i.organizationName ?? 'An organization'}
            description={`${i.inviterEmail ? `From ${i.inviterEmail}, as` : 'As'} ${i.role}`}
            control={
              <>
                <Button size="sm" variant="ghost" disabled={pending} onClick={() => answer(i.id, i.organizationId, false)}>
                  Decline
                </Button>
                <Button size="sm" disabled={pending} onClick={() => answer(i.id, i.organizationId, true)}>
                  Join
                </Button>
              </>
            }
          />
        ))}
        {!invitations.length && <SettingsRow label="No invitations" description="Invitations to an organization show up here" />}
      </SettingsGroup>
      <SettingsStatus error={error} />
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
