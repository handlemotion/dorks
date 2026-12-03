import { useState, type ReactNode } from 'react'
import type { AccountScope, AgentAccounts, AgentSource, Settings } from '@dorks/client'
import { useDorksClient } from '@dorks/client/react'
import { Button } from '@dorks/ui/button'
import { Dialog, DialogContent } from '@dorks/ui/dialog'
import { Field, FieldLabel } from '@dorks/ui/field'
import { Input } from '@dorks/ui/input'
import { LOGOS, Logo } from '@dorks/ui/logo'
import { AntigravitySignIn, CliSignIn, CodexSignIn } from '../AntigravitySignIn'
import { usePending } from '../../lib/pending'
import { SettingsGroup, SettingsRow, SettingsSection, SettingsSections, SettingsSelectRow, SettingsStatus, type SettingsOption } from './kit'
import { SettingsDialogHeader } from './kit/dialog'

/**
 * A personal workspace connects its own subscriptions. A team has two kinds (dorks-cloud src/runtime/agentAccounts.ts): the team's,
 * Claude Code and Codex, which owners and admins connect for everyone; and each member's own Claude Code, Codex and Devin, the same as
 * in their personal workspace. Antigravity runs a team's sessions on its Gemini API key only. Each member picks which one their sessions use for Claude Code and Codex.
 */
export function ConnectionsPage({ settings }: { settings: Settings }) {
  if (settings.accounts) return <TeamConnections settings={settings} accounts={settings.accounts} />
  return (
    <SettingsSections>
      <SettingsGroup label="Provider connections">
        <OwnAccounts settings={settings} own={settings} />
      </SettingsGroup>
    </SettingsSections>
  )
}

const SOURCES: readonly SettingsOption<AgentSource>[] = [
  { value: 'shared', label: 'Team Subscription' },
  { value: 'personal', label: 'Your Subscription' },
]

function TeamConnections({ settings, accounts }: { settings: Settings; accounts: AgentAccounts }) {
  const { actions } = useDorksClient()
  const { team, own, use } = accounts
  const { run, error } = usePending()
  const missing = (agent: 'claude' | 'codex') => {
    const from = use[agent] === 'personal' ? own : team
    return (agent === 'claude' ? from.claudeToken : !!from.codexAccount) ? undefined : 'Not connected'
  }
  const pick = (agent: 'claude' | 'codex') => (source: AgentSource) => void run(() => actions.setAgentAccounts({ [agent]: source }))
  return (
    <SettingsSections>
      <SettingsSection title="Your sessions use">
        <SettingsGroup>
          <SettingsSelectRow icon={MARKS.claude} label="Claude Code" description={missing('claude')} value={use.claude} options={SOURCES} onValueChange={pick('claude')} />
          <SettingsSelectRow icon={MARKS.codex} label="Codex" description={missing('codex')} value={use.codex} options={SOURCES} onValueChange={pick('codex')} />
        </SettingsGroup>
        <SettingsStatus error={error} />
      </SettingsSection>
      <SettingsSection title="Team subscriptions" description="Everyone on the team can use these. Owners and admins connect them.">
        <SettingsGroup>
          <Account name="Claude Code" provider="claude" connected={team.claudeToken}>
            <ClaudeToken connected={team.claudeToken} />
          </Account>
          <Account name="Codex" provider="codex" connected={!!team.codexAccount} email={team.codexAccount?.email}>
            <CodexSignIn settings={{ ...settings, codexAccount: team.codexAccount, codexSignIn: team.codexSignIn }} signOut />
          </Account>
        </SettingsGroup>
      </SettingsSection>
      <SettingsSection title="Your subscriptions" description="Your own, the same in every workspace. Only your sessions use them.">
        <SettingsGroup>
          <OwnAccounts settings={settings} own={own} account="personal" />
        </SettingsGroup>
      </SettingsSection>
    </SettingsSections>
  )
}

/** Every agent's sign-in in one place: a personal workspace's, or a team member's own (`account="personal"`: no Antigravity). */
function OwnAccounts({ settings, own, account }: { settings: Settings; own: AgentAccounts['own'] | Settings; account?: AccountScope }) {
  const view: Settings = { ...settings, ...own }
  return (
    <>
      <Account name="Claude Code" provider="claude" connected={!!own.claudeToken}>
        <ClaudeToken connected={!!own.claudeToken} account={account} />
      </Account>
      <Account name="Codex" provider="codex" connected={!!own.codexAccount} email={own.codexAccount?.email}>
        <CodexSignIn settings={view} signOut account={account} />
      </Account>
      {/* A Google sign-in is one person's: a team runs Antigravity on its Gemini API key, so only a personal workspace offers it. */}
      {!account && settings.antigravityAvailable !== false && (
        <Account name="Antigravity" provider="antigravity" connected={!!view.antigravityToken}>
          <AntigravitySignIn settings={view} signOut />
        </Account>
      )}
      {(account || settings.devinAvailable) && (
        <Account name="Devin" provider="devin" connected={!!own.devinReady}>
          <DevinSignIn connected={!!own.devinReady} account={account} />
        </Account>
      )}
    </>
  )
}

type Provider = 'claude' | 'codex' | 'antigravity' | 'devin'

const markOf = (provider: Provider) =>
  function Mark({ className }: { className?: string }) {
    return (
      <span className={provider === 'devin' ? `${className ?? ''} dark:invert` : className}>
        <Logo {...LOGOS[provider]} />
      </span>
    )
  }
const MARKS: Record<Provider, ReturnType<typeof markOf>> = { claude: markOf('claude'), codex: markOf('codex'), antigravity: markOf('antigravity'), devin: markOf('devin') }

function Account({ name, provider, connected, email, children }: { name: string; provider: Provider; connected: boolean; email?: string | null; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const Mark = MARKS[provider]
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

function ClaudeToken({ connected, account }: { connected: boolean; account?: AccountScope }) {
  const { actions } = useDorksClient()
  const [token, setToken] = useState('')
  const { run, pending, error } = usePending()
  const save = (value: string) =>
    void run(async () => {
      await actions.updateSettings({ claudeToken: value }, account)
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

function DevinSignIn({ connected, account }: { connected: boolean; account?: AccountScope }) {
  const { actions } = useDorksClient()
  const [view, setView] = useState<Awaited<ReturnType<typeof actions.signInDevin>>>()
  const [fallback, setFallback] = useState(false)
  const restart = usePending()
  const signOut = async () => {
    await actions.updateSettings({ devinCredentials: '' }, account)
    setView(undefined)
  }
  return (
    <div className="flex flex-col gap-4">
      <CliSignIn
        signedIn={connected}
        view={view}
        label="Sign in with Devin"
        start={async () => {
          const started = await actions.signInDevin(account)
          setView(started)
          return started
        }}
        finish={async (url) => {
          await actions.finishDevinSignIn(url, account)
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
              await actions.cancelDevinSignIn(account)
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
      {!connected && !view && fallback && <DevinCredentials account={account} />}
    </div>
  )
}

function DevinCredentials({ account }: { account?: AccountScope }) {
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
          await actions.updateSettings({ devinCredentials: credentials }, account)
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
