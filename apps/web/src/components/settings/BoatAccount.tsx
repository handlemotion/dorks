import { useState } from 'react'
import type { Settings } from '@dorks/client'
import { useDorksClient } from '@dorks/client/react'
import { Button } from '@dorks/ui/button'
import { Field, FieldLabel } from '@dorks/ui/field'
import { Input } from '@dorks/ui/input'
import { openExternal } from '../../lib/desktop'
import { usePending } from '../../lib/pending'
import { SettingsDialog, SettingsGroup, SettingsRow, SettingsStatus } from './kit'

export function BoatAccount({ settings }: { settings: Settings }) {
  const { actions } = useDorksClient()
  const [manual, setManual] = useState(false)
  const [waiting, setWaiting] = useState(false)
  const { run, pending, error } = usePending()
  const oauth = settings.boatOAuth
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
        description={settings.boatKey ? 'Connected' : waiting ? 'Finish signing in in your browser' : 'Not connected'}
        control={
          settings.boatKey ? (
            <Button size="sm" variant="outline" disabled={pending} onClick={disconnect}>
              Disconnect
            </Button>
          ) : oauth?.available ? (
            <Button size="sm" variant="outline" disabled={pending} onClick={signIn}>
              {waiting ? 'Open sign-in again' : 'Connect'}
            </Button>
          ) : (
            <Button size="sm" variant="outline" onClick={() => setManual(true)}>
              Connect
            </Button>
          )
        }
      />
      <SettingsStatus error={error} />
      {manual && <BoatKey org={settings.boatOrg ?? ''} onClose={() => setManual(false)} />}
    </SettingsGroup>
  )
}

function BoatKey({ org, onClose }: { org: string; onClose: () => void }) {
  const { actions } = useDorksClient()
  const [key, setKey] = useState('')
  const [organization, setOrganization] = useState(org)
  const { run, pending, error } = usePending()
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
      error={error}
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
