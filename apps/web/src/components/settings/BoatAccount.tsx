import { useState } from 'react'
import type { Settings } from '@dorks/client'
import { useDorksClient } from '@dorks/client/react'
import { Field, FieldLabel } from '@dorks/ui/field'
import { Input } from '@dorks/ui/input'
import { openExternal } from '../../lib/desktop'
import { usePending } from '../../lib/pending'
import { SettingsActionRow, SettingsDialog, SettingsGroup, SettingsSection, type Tone } from './kit'

function boatState(settings: Settings, waiting: boolean): { tone: Tone; label: string; description: string; revoked: boolean } {
  const oauth = settings.boatOAuth
  if (settings.boatKey) {
    if (oauth?.connected && oauth.lastFailure) {
      return { tone: 'warning', label: 'Renewal failed', description: `Connected · Last renewal failed ${at(oauth.lastFailure.at)}: ${oauth.lastFailure.reason}`, revoked: false }
    }
    return { tone: 'connected', label: 'Connected', description: 'Cloud machines for worker sandboxes', revoked: false }
  }
  if (waiting) return { tone: 'signing_in', label: 'Signing in', description: 'Finish signing in in your browser', revoked: false }
  if (oauth?.revoked) {
    const reason = oauth.revoked.reason.replace(/^Boat refused Dorks' sign-in \((.*)\): connect Boat again$/, '$1')
    return { tone: 'error', label: 'Disconnected', description: `Boat disconnected Dorks ${at(oauth.revoked.at)}: ${reason}`, revoked: true }
  }
  return { tone: 'idle', label: 'Not connected', description: 'Not connected', revoked: false }
}

export function BoatAccount({ settings }: { settings: Settings }) {
  const { actions } = useDorksClient()
  const [manual, setManual] = useState(false)
  const [waiting, setWaiting] = useState(false)
  const { run, pending } = usePending()
  const oauth = settings.boatOAuth
  const connected = !!settings.boatKey
  const state = boatState(settings, waiting)
  const signIn = () =>
    void run(async () => {
      const next = await actions.signInBoat()
      if (next?.url) {
        openExternal(next.url)
        setWaiting(true)
      }
    })
  const disconnect = () =>
    void run(async () => {
      await actions.updateSettings({ boatKey: '' })
      setWaiting(false)
    })
  const connectLabel = oauth?.available ? (waiting ? 'Open again' : oauth.revoked ? 'Reconnect' : 'Connect') : 'Connect'
  return (
    <SettingsSection title="Sandbox" /* settings-kit: allow: standalone sandbox provider island */>
      <SettingsGroup label="Sandbox provider">
        <SettingsActionRow
          faviconUrl="https://boat.dev"
          status={state.tone}
          statusLabel={state.label}
          label="Boat"
          description={state.description}
          error={state.revoked ? state.description : undefined}
          actionLabel={connected ? 'Disconnect' : connectLabel}
          actionVariant={connected ? 'danger' : 'default'}
          actionDisabled={pending}
          onAction={connected ? disconnect : oauth?.available ? signIn : () => setManual(true)}
        />
        {manual && <BoatKey org={settings.boatOrg ?? ''} onClose={() => setManual(false)} />}
      </SettingsGroup>
    </SettingsSection>
  )
}

const at = (ms: number) => new Date(ms).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

function BoatKey({ org, onClose }: { org: string; onClose: () => void }) {
  const { actions } = useDorksClient()
  const [key, setKey] = useState('')
  const [organization, setOrganization] = useState(org)
  const { run, pending } = usePending()
  return (
    <SettingsDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      title="Connect Boat"
      submitLabel="Connect"
      disabled={!key.trim()}
      pending={pending}
      onSubmit={() =>
        void run(async () => {
          await actions.updateSettings({ boatKey: key.trim(), boatOrg: organization.trim() })
          onClose()
        })
      }
    >
      <Field>
        <FieldLabel htmlFor="boat-key">API Key</FieldLabel>
        <Input id="boat-key" type="password" autoComplete="off" value={key} onChange={(event) => setKey(event.target.value)} />
      </Field>
      <Field>
        <FieldLabel htmlFor="boat-org">Organization</FieldLabel>
        <Input id="boat-org" placeholder="Personal wallet" value={organization} onChange={(event) => setOrganization(event.target.value)} />
      </Field>
    </SettingsDialog>
  )
}
