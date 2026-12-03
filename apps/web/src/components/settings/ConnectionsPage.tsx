import { useState, type ReactNode } from 'react'
import type { Settings } from '@dorks/client'
import { useDorksClient } from '@dorks/client/react'
import { Button } from '@dorks/ui/button'
import { Dialog, DialogContent } from '@dorks/ui/dialog'
import { Field, FieldLabel } from '@dorks/ui/field'
import { Input } from '@dorks/ui/input'
import { LOGOS, Logo } from '@dorks/ui/logo'
import { AntigravitySignIn, CliSignIn, CodexSignIn } from '../AntigravitySignIn'
import { usePending } from '../../lib/pending'
import { SettingsGroup, SettingsRow, SettingsSections, SettingsStatus } from './kit'
import { SettingsDialogHeader } from './kit/dialog'

export function ConnectionsPage({ settings }: { settings: Settings }) {
  return (
    <SettingsSections>
      <SettingsGroup label="Provider connections">
        <Account name="Claude Code" provider="claude" connected={settings.claudeToken}>
          <ClaudeToken connected={settings.claudeToken} />
        </Account>
        <Account name="Codex" provider="codex" connected={!!settings.codexAccount} email={settings.codexAccount?.email}>
          <CodexSignIn settings={settings} signOut />
        </Account>
        {settings.antigravityAvailable !== false && (
          <Account name="Antigravity" provider="antigravity" connected={!!settings.antigravityToken}>
            <AntigravitySignIn settings={settings} signOut />
          </Account>
        )}
        {settings.devinAvailable && (
          <Account name="Devin" provider="devin" connected={!!settings.devinReady}>
            <DevinSignIn connected={!!settings.devinReady} />
          </Account>
        )}
      </SettingsGroup>
    </SettingsSections>
  )
}

type Provider = 'claude' | 'codex' | 'antigravity' | 'devin'

function Account({ name, provider, connected, email, children }: { name: string; provider: Provider; connected: boolean; email?: string | null; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const Mark = ({ className }: { className?: string }) => (
    <span className={provider === 'devin' ? `${className ?? ''} dark:invert` : className}>
      <Logo {...LOGOS[provider]} />
    </span>
  )
  const status = connected ? (email ? `Signed in as ${email}` : 'Signed in') : 'Not signed in'
  return (
    <>
      <SettingsRow
        icon={Mark}
        label={name}
        description={status}
        control={
          <Button size="sm" variant="outline" aria-label={connected ? `Manage ${name}` : `Connect ${name}`} onClick={() => setOpen(true)}>
            {connected ? 'Manage' : 'Connect'}
          </Button>
        }
      />
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <SettingsDialogHeader title={name} description={status} />
          {open && <div data-slot="dialog-body">{children}</div>}
        </DialogContent>
      </Dialog>
    </>
  )
}

function ClaudeToken({ connected }: { connected: boolean }) {
  const { actions } = useDorksClient()
  const [token, setToken] = useState('')
  const { run, pending, error } = usePending()
  const save = (value: string) =>
    void run(async () => {
      await actions.updateSettings({ claudeToken: value })
      setToken('')
    })
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault()
        if (token.trim()) save(token.trim())
      }}
    >
      <p className="text-sm text-muted-foreground">
        Run <code>claude setup-token</code> to connect your Claude subscription.
      </p>
      <Field>
        <FieldLabel htmlFor="claude-token">Claude Token</FieldLabel>
        <Input id="claude-token" type="password" autoComplete="off" value={token} onChange={(event) => setToken(event.target.value)} />
      </Field>
      <div className="flex justify-end gap-2">
        {connected && (
          <Button type="button" size="sm" variant="destructive" disabled={pending} onClick={() => save('')}>
            Sign out
          </Button>
        )}
        <Button type="submit" size="sm" variant="outline" disabled={!token.trim() || pending}>
          Save token
        </Button>
      </div>
      <SettingsStatus error={error} />
    </form>
  )
}

function DevinSignIn({ connected }: { connected: boolean }) {
  const { actions } = useDorksClient()
  const [view, setView] = useState<Awaited<ReturnType<typeof actions.signInDevin>>>()
  const [fallback, setFallback] = useState(false)
  const restart = usePending()
  const signOut = async () => {
    await actions.updateSettings({ devinCredentials: '' })
    setView(undefined)
  }
  return (
    <div className="flex flex-col gap-4">
      <CliSignIn
        signedIn={connected}
        view={view}
        label="Sign in with Devin"
        start={async () => {
          const started = await actions.signInDevin()
          setView(started)
          return started
        }}
        finish={async (url) => {
          await actions.finishDevinSignIn(url)
          setView(undefined)
        }}
        pastePlaceholder="http://127.0.0.1:…/callback?code=…"
        onSignOut={signOut}
      />
      {!connected && view && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="self-start"
          disabled={restart.pending}
          onClick={() =>
            void restart.run(async () => {
              await actions.cancelDevinSignIn()
              setView(undefined)
            })
          }
        >
          Start over
        </Button>
      )}
      <SettingsStatus error={restart.error} />
      {!connected && !view && !fallback && (
        <Button type="button" size="sm" variant="outline" className="self-start" onClick={() => setFallback(true)}>
          Use credentials file
        </Button>
      )}
      {!connected && !view && fallback && <DevinCredentials />}
    </div>
  )
}

function DevinCredentials() {
  const { actions } = useDorksClient()
  const [file, setFile] = useState<File>()
  const { run, pending, error } = usePending()
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault()
        if (!file) return
        void run(async () => {
          if (file.size > 16 * 1024) throw new Error('Choose a Devin credentials.toml file under 16 KB.')
          const credentials = (await file.text()).trim()
          if (!credentials) throw new Error('The Devin credentials file is empty.')
          await actions.updateSettings({ devinCredentials: credentials })
        })
      }}
    >
      <p className="text-sm text-muted-foreground">
        Run <code>devin auth login</code> and choose <code>credentials.toml</code> from <code>~/.local/share/devin</code>.
      </p>
      <Field>
        <FieldLabel htmlFor="devin-credentials">Devin Credentials</FieldLabel>
        <Input id="devin-credentials" type="file" accept=".toml" onChange={(event) => setFile(event.target.files?.[0])} />
      </Field>
      <Button type="submit" size="sm" variant="outline" className="self-end" disabled={!file || pending}>
        Save credentials
      </Button>
      <SettingsStatus error={error} />
    </form>
  )
}
