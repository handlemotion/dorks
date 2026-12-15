import { useState } from 'react'
import type { Settings } from '@dorks/client'
import { useDorksClient } from '@dorks/client/react'
import { Button } from '@dorks/ui/button'
import { Field, FieldLabel } from '@dorks/ui/field'
import { Input } from '@dorks/ui/input'
import { openExternal } from '../../lib/desktop'
import { usePending } from '../../lib/pending'
import { SettingsDialog, SettingsGroup, SettingsRow } from './kit'

export function BoatAccount({ settings }: { settings: Settings }) {
  const { actions } = useDorksClient()
  const [manual, setManual] = useState(false)
  const [waiting, setWaiting] = useState(false)
  const { run, pending } = usePending()
  const oauth = settings.boatOAuth
  const description = settings.boatKey
    ? oauth?.connected && oauth.lastFailure
      ? `Connected. Last renewal failed ${at(oauth.lastFailure.at)}: ${oauth.lastFailure.reason}`
      : 'Connected'
    : waiting
      ? 'Finish signing in in your browser'
      : oauth?.revoked
        ? `Boat disconnected Dorks ${at(oauth.revoked.at)}: ${oauth.revoked.reason.replace(/^Boat refused Dorks' sign-in \((.*)\): connect Boat again$/, '$1')}`
        : 'Not connected'
  const signIn = () =>
    void run(async () => {
      const state = await actions.signInBoat()
      if (state?.url) {
        openExternal(state.url)
        setWaiting(true)
      }
    })
  const disconnect = () =>
    void run(async () => {
      await actions.updateSettings({ boatKey: '' })
      setWaiting(false)
    })
  return (
    <SettingsGroup label="Sandbox provider">
      <SettingsRow
        label="Boat"
        description={description}
        control={
          settings.boatKey ? (
            <Button size="sm" variant="outline" disabled={pending} onClick={disconnect}>
              Disconnect
            </Button>
          ) : oauth?.available ? (
            <Button size="sm" variant="outline" disabled={pending} onClick={signIn}>
              {waiting ? 'Open sign-in again' : oauth.revoked ? 'Reconnect' : 'Connect'}
            </Button>
          ) : (
            <Button size="sm" variant="outline" onClick={() => setManual(true)}>
              Connect
            </Button>
          )
        }
      />
      {manual && <BoatKey org={settings.boatOrg ?? ''} onClose={() => setManual(false)} />}
    </SettingsGroup>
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
