import { useState } from 'react'
import type { Settings } from '@dorks/client'
import { useDorksClient } from '@dorks/client/react'
import { Button } from '@dorks/ui/button'
import { openExternal } from '../../lib/desktop'
import { usePending } from '../../lib/pending'
import { AntigravitySignIn, CodexSignIn } from '../AntigravitySignIn'
import { SettingsGroup, SettingsGroupBody, SettingsInputRow, SettingsRow, SettingsSection, SettingsSections, SETTINGS_TONE, SettingsStatus, useSettingsForm } from './kit'

// Settings › Connections: the accounts the workspace's agents work with. AI accounts (a Claude token, Codex's ChatGPT sign-in,
// Antigravity's Google sign-in) and Boat, where sessions run (GitHub is the Dorks Agents app's installations, on Settings ›
// Organization; Sentry, for automations, is the Sentry plugin). Token fields are write-only: the server only says whether one is
// stored, and the input is cleared after saving.

export function ConnectionsPage({ settings }: { settings: Settings }) {
  return (
    <SettingsSections>
      <AiAccounts settings={settings} />
      <Boat settings={settings} />
    </SettingsSections>
  )
}

// ---------------------------------------------------------------- AI accounts

const signedIn = (yes: boolean, as?: string | null) => <span className={yes ? SETTINGS_TONE.default : SETTINGS_TONE.muted}>{yes ? `Signed in${as ? ` as ${as}` : ''}` : 'Not signed in'}</span>

function AiAccounts({ settings }: { settings: Settings }) {
  const { actions } = useDorksClient()
  const [token, setToken] = useState('')
  useSettingsForm('claude-token', {
    dirty: !!token.trim(),
    save: async () => (await actions.updateSettings({ claudeToken: token.trim() }), setToken('')),
    reset: () => setToken(''),
  })
  return (
    <SettingsSection title="AI accounts">
      <SettingsGroup label="ai accounts">
        <SettingsRow label="Claude Code" description={signedIn(!!settings.claudeToken)} />
        <SettingsRow label="Codex" description={signedIn(!!settings.codexAccount, settings.codexAccount?.email)} control={<CodexSignIn settings={settings} signOut />} />
        <SettingsRow label="Antigravity" description={signedIn(!!settings.antigravityToken)} control={<AntigravitySignIn settings={settings} signOut />} />
      </SettingsGroup>
      {settings.devinAvailable && <DevinAccount connected={!!settings.devinReady} />}
      <SettingsGroup label="claude token">
        <SettingsInputRow
          id="claude-token"
          label="Claude token"
          aria-label="claude token"
          type="password"
          autoComplete="off"
          placeholder={settings.claudeToken ? 'Replace the token' : 'sk-ant-oat01-…'}
          value={token}
          onChange={(e) => setToken(e.target.value)}
        />
      </SettingsGroup>
    </SettingsSection>
  )
}

function DevinAccount({ connected }: { connected: boolean }) {
  const { actions } = useDorksClient()
  const [file, setFile] = useState<File>()
  const [inputKey, setInputKey] = useState(0)
  const signOut = usePending()
  const reset = () => {
    setFile(undefined)
    setInputKey((key) => key + 1)
  }
  useSettingsForm('devin-credentials', {
    dirty: !!file,
    save: async () => {
      if (!file) return
      if (file.size > 16 * 1024) throw new Error('Choose a Devin credentials.toml file under 16 KB.')
      const credentials = (await file.text()).trim()
      if (!credentials) throw new Error('The Devin credentials file is empty.')
      await actions.updateSettings({ devinCredentials: credentials })
      reset()
    },
    reset,
  })
  return (
    <SettingsGroup label="Devin account">
      <SettingsRow
        label="Devin"
        description={connected ? 'CLI credentials saved' : 'Not connected'}
        control={
          connected && (
            <Button
              type="button"
              size="sm"
              variant="destructive"
              disabled={signOut.pending}
              onClick={() =>
                void signOut.run(async () => {
                  await actions.updateSettings({ devinCredentials: '' })
                  reset()
                })
              }
            >
              Sign out
            </Button>
          )
        }
      />
      <SettingsInputRow key={inputKey} id="devin-credentials" label="Devin Credentials" type="file" accept=".toml" onChange={(e) => setFile(e.target.files?.[0])} />
      <SettingsGroupBody>
        <p>
          Run <code>devin auth login</code> and choose <code>credentials.toml</code> from <code>~/.local/share/devin</code> for cloud sessions. Local sessions use your CLI sign-in directly.
        </p>
      </SettingsGroupBody>
      <SettingsStatus error={signOut.error} />
    </SettingsGroup>
  )
}

// ---------------------------------------------------------------- Boat

/**
 * The Boat account sessions run in. A Dorks Teams org signs in with Boat (Boat's OAuth, through the Worker: Connect opens Boat's consent
 * page, the callback updates the settings live; Disconnect revokes the grant); an API key works everywhere, as the fallback.
 */
function Boat({ settings }: { settings: Settings }) {
  const { actions } = useDorksClient()
  const [key, setKey] = useState('')
  const storedOrg = settings.boatOrg ?? ''
  const [org, setOrg] = useState(storedOrg)
  const [waiting, setWaiting] = useState(false)
  const signIn = usePending()
  useSettingsForm('boat', {
    dirty: !!key.trim() || org.trim() !== storedOrg,
    save: async () => (await actions.updateSettings({ ...(key.trim() ? { boatKey: key.trim() } : {}), boatOrg: org.trim() }), setKey('')),
    reset: () => (setKey(''), setOrg(storedOrg)),
  })
  const oauth = settings.boatOAuth
  const keySaved = oauth ? (oauth.keySaved ?? (settings.boatKey && !oauth.connected)) : settings.boatKey
  return (
    <SettingsSection title="Boat">
      {oauth && (
        <SettingsGroup label="sign in with boat">
          <SettingsRow
            label="Boat account"
            description={
              oauth.connected ? (
                <span className={SETTINGS_TONE.success}>Connected</span>
              ) : waiting ? (
                'Finish signing in in your browser'
              ) : oauth.available ? (
                'Not connected'
              ) : (
                'Sign-in not available here yet'
              )
            }
            control={
              oauth.connected ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={signIn.pending}
                  onClick={() =>
                    void signIn.run(async () => {
                      setWaiting(false)
                      await actions.signOutBoat()
                    })
                  }
                >
                  Disconnect
                </Button>
              ) : (
                <Button
                  type="button"
                  size="sm"
                  disabled={signIn.pending || !oauth.available}
                  onClick={() =>
                    void signIn.run(async () => {
                      const state = await actions.signInBoat()
                      if (state?.url) {
                        openExternal(state.url)
                        setWaiting(true)
                      }
                    })
                  }
                >
                  {signIn.pending ? 'Opening…' : waiting ? 'Open again' : 'Sign in with Boat'}
                </Button>
              )
            }
          />
        </SettingsGroup>
      )}
      <SettingsStatus error={signIn.error} />
      <SettingsGroup label="boat account">
        <SettingsInputRow
          id="boat-key"
          label="API key"
          description={keySaved ? 'Saved' : 'Not set'}
          aria-label="boat api key"
          type="password"
          autoComplete="off"
          placeholder={keySaved ? 'Replace the key' : 'boat_…'}
          value={key}
          onChange={(e) => setKey(e.target.value)}
        />
        <SettingsInputRow id="boat-org" label="Organization" aria-label="boat organization" autoComplete="off" placeholder="Personal wallet" value={org} onChange={(e) => setOrg(e.target.value)} />
      </SettingsGroup>
    </SettingsSection>
  )
}
