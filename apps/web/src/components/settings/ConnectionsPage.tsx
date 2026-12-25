import { useEffect, useState, type ReactNode } from 'react'
import type { AccountScope, AgentAccounts, AgentSource, ConnectFlow, ConnectProvider, Settings } from '@dorks/client'
import { useDorksClient, useUsage } from '@dorks/client/react'
import { nscTokenCreateCommand } from '@dorks/shared'
import { MicFilledIcon, SmartphoneIcon } from '@dorks/ui/icons'
import { AppleLogo } from '../OsLogos'
import { Button } from '@dorks/ui/button'
import { Dialog, DialogContent } from '@dorks/ui/dialog'
import { Field, FieldLabel } from '@dorks/ui/field'
import { Input } from '@dorks/ui/input'
import { LOGOS, Logo } from '@dorks/ui/logo'
import { AntigravitySignIn, CliSignIn, CodexSignIn } from '../AntigravitySignIn'
import { DictationKeyDialog } from '../Dictation'
import { browserSpeech } from '../../lib/dictation/browser'
import { dictationEngine, ENGINE_LABELS } from '../../lib/dictation/engine'
import { usePending } from '../../lib/pending'
import { SettingsActionRow, SettingsGroup, SettingsSection, SettingsSections, SettingsSelectRow, type SettingsOption } from './kit'
import { SettingsDialogHeader } from './kit/dialog'

/**
 * A personal workspace connects its own subscriptions. In a team (dorks-cloud src/runtime/agentAccounts.ts) each member connects their
 * own, every agent, the same as in their personal workspace: Claude Code is never a team's. While hosted Codex is on, owners and admins
 * may also connect the team's Codex, and each member picks which one their Codex workers use.
 */
export function ConnectionsPage({ settings }: { settings: Settings }) {
  if (settings.accounts) return <TeamConnections settings={settings} accounts={settings.accounts} />
  return (
    <SettingsSections>
      <SettingsSection title="Providers">
        <SettingsGroup label="Provider connections">
          <OwnAccounts settings={settings} own={settings} />
          <DictationAccount settings={settings} />
        </SettingsGroup>
      </SettingsSection>
      <Machines settings={settings} />
    </SettingsSections>
  )
}

/**
 * Paid machines beside Linux sandboxes (docs/mac-workers.md), on the workspace's own accounts, as with Boat: Namespace for Mac workers,
 * Run Cloud for the iOS simulators Linux workers lease. Each row says this month's minutes and their list price. Only cloud servers offer
 * them (`Settings.mac`).
 */
function Machines({ settings }: { settings: Settings }) {
  const runtimes = useUsage()?.runtimes
  if (!settings.mac) return null
  const spent = (kind: 'mac' | 'simulator') => {
    const k = runtimes?.kinds.find((r) => r.kind === kind)
    return k && k.minutes > 0 ? ` · ${k.minutes} min this month (${dollars.format(k.usd)})` : ''
  }
  const status = (connected: boolean, hosted: boolean, kind: 'mac' | 'simulator') => (connected ? 'Connected' : hosted ? 'Included with your plan' : 'Not connected') + spent(kind)
  return (
    <SettingsSection title="Machines" description="Your own accounts, billed by the minute.">
      <SettingsGroup>
        <MachineKey
          icon={AppleLogo}
          name="Mac workers"
          description={status(!!settings.namespaceKey, settings.mac.billing === 'dorks-hosted', 'mac')}
          connected={!!settings.namespaceKey}
          included={settings.mac.billing === 'dorks-hosted'}
          field="namespaceToken"
          provider="namespace"
          canConnect={!!settings.local?.available}
          label="Namespace Token"
          help={
            <>
              macOS VMs with Xcode on your Namespace account, about $0.06 a minute. Connect from your Mac, or run the command below and paste what it prints. The token needs every action in it:
              without <code>exec</code> a Mac is created and then cannot be set up.
            </>
          }
          command={nscTokenCreateCommand()}
          region
        />
        <MachineKey
          icon={SmartphoneIcon}
          name="iOS simulators"
          description={status(!!settings.runcloudKey, settings.simulators?.billing === 'dorks-hosted', 'simulator')}
          connected={!!settings.runcloudKey}
          included={settings.simulators?.billing === 'dorks-hosted'}
          field="runcloudKey"
          provider="runcloud"
          canConnect={!!settings.local?.available}
          label="Run Cloud API Key"
          help={<>Linux workers lease a hosted iPhone simulator from your Run Cloud account, $0.02 an active minute ($15 a month free with a card). Create an API key in the run.cloud dashboard.</>}
        />
      </SettingsGroup>
    </SettingsSection>
  )
}

/**
 * Connect from your Mac (docs/connect.md): the credential is made on the reader's own Mac and saved to this workspace from there, so
 * it never passes through this page. Namespace: the browser opens on the Mac for the owner to approve. Run Cloud: its dashboard opens
 * there and the key is pasted in the field below.
 */
function ConnectFromMac({ provider, available, region }: { provider: ConnectProvider; available: boolean; region?: string }) {
  const { actions } = useDorksClient()
  const [flow, setFlow] = useState<ConnectFlow | null>(null)
  const [error, setError] = useState('')
  const { run, pending } = usePending()
  const open = flow?.status === 'running' || flow?.status === 'waiting'
  useEffect(() => {
    if (!flow?.id || !open) return
    const id = flow.id
    const timer = setInterval(() => void actions.connectFlow(id).then(setFlow, (e: unknown) => setError(e instanceof Error ? e.message : 'Lost track of it')), 2000)
    return () => clearInterval(timer)
  }, [actions, flow?.id, open])
  const start = () =>
    void run(async () => {
      setError('')
      try {
        setFlow(await actions.startConnect(provider, region))
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Could not start it')
      }
    })
  return (
    <div data-testid="connect-from-mac" className="flex flex-col gap-2 rounded-lg border p-3">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-medium">Connect from your Mac</p>
          <p className="text-sm text-muted-foreground" role="status">
            {error ||
              flow?.error ||
              (flow
                ? flow.step
                : available
                  ? provider === 'namespace'
                    ? 'Dorks installs nsc if needed, you approve in the browser.'
                    : 'Dorks opens the dashboard on your Mac. Paste the key below.'
                  : 'Open the Dorks app on your Mac, signed in, to connect from it.')}
          </p>
        </div>
        <Button type="button" size="sm" variant="outline" disabled={!available || pending || open} onClick={start}>
          {flow?.status === 'done' ? 'Connected' : open ? 'Working…' : 'Connect'}
        </Button>
      </div>
    </div>
  )
}

const dollars = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' })

function MachineKey({
  icon,
  name,
  description,
  connected,
  included,
  field,
  provider,
  canConnect,
  label,
  help,
  command,
  region,
}: {
  icon: React.ComponentType<{ className?: string }>
  name: string
  description: string
  connected: boolean
  included?: boolean
  field: 'namespaceToken' | 'runcloudKey'
  /** What Connect from your Mac makes (docs/connect.md). */
  provider: ConnectProvider
  /** One of the reader's Macs is connected now, so the credential can be made there. */
  canConnect: boolean
  label: string
  help: ReactNode
  /** The command that makes the credential by hand, shown to copy. */
  command?: string
  /** Namespace's region beside the token (us when empty). */
  region?: boolean
}) {
  const { actions } = useDorksClient()
  const [open, setOpen] = useState(false)
  const [key, setKey] = useState('')
  const [where, setWhere] = useState('')
  const { run, pending } = usePending()
  const save = (value: string) =>
    void run(async () => {
      await actions.updateSettings({ [field]: value, ...(region && value ? { namespaceRegion: where.trim() } : {}) })
      setKey('')
      setOpen(false)
    })
  const id = `machine-${field}`
  const active = connected || included
  return (
    <>
      <SettingsActionRow
        icon={icon}
        status={active ? 'connected' : 'idle'}
        statusLabel={connected ? 'Connected' : included ? 'Included' : 'Not connected'}
        label={name}
        description={description}
        actionLabel={connected ? 'Manage' : 'Connect'}
        actionAriaLabel={connected ? `Manage ${name}` : `Connect ${name}`}
        onAction={() => setOpen(true)}
      />
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <SettingsDialogHeader title={name} description={description} />
          {open && (
            <form
              data-slot="dialog-body"
              className="flex flex-col gap-4"
              onSubmit={(event) => {
                event.preventDefault()
                if (key.trim()) save(key.trim())
              }}
            >
              <p className="text-sm text-muted-foreground">{help}</p>
              {command && (
                <pre data-testid="machine-command" className="rounded-md bg-muted px-3 py-2 font-mono text-xs break-all whitespace-pre-wrap text-foreground select-all">
                  {command}
                </pre>
              )}
              <ConnectFromMac provider={provider} available={canConnect} region={region ? where.trim() || undefined : undefined} />
              <Field>
                <FieldLabel htmlFor={id}>{label}</FieldLabel>
                <Input id={id} type="password" autoComplete="off" value={key} onChange={(event) => setKey(event.target.value)} />
              </Field>
              {region && (
                <Field>
                  <FieldLabel htmlFor={`${id}-region`}>Region</FieldLabel>
                  <Input id={`${id}-region`} placeholder="us" autoComplete="off" value={where} onChange={(event) => setWhere(event.target.value)} />
                </Field>
              )}
              <div className="flex justify-end gap-2">
                {connected && (
                  <Button type="button" size="sm" variant="destructive" disabled={pending} onClick={() => save('')}>
                    Disconnect
                  </Button>
                )}
                <Button type="submit" size="sm" variant="outline" disabled={!key.trim() || pending}>
                  {connected ? 'Replace' : 'Connect'}
                </Button>
              </div>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </>
  )
}

const SOURCES: readonly SettingsOption<AgentSource>[] = [
  { value: 'shared', label: 'Team subscription' },
  { value: 'personal', label: 'Your subscription' },
]

function TeamConnections({ settings, accounts }: { settings: Settings; accounts: AgentAccounts }) {
  const { actions } = useDorksClient()
  const { team, own, use } = accounts
  const { run } = usePending()
  const connected = !!(use.codex === 'personal' ? own : team).codexAccount
  return (
    <SettingsSections>
      {settings.codexHosted !== false && (
        <SettingsSection title="Codex" description="Owners and admins connect the team's. Each member picks which one their workers use.">
          <SettingsGroup>
            <SettingsSelectRow
              icon={MARKS.codex}
              label="Your workers use"
              description={connected ? undefined : 'Not connected'}
              value={use.codex}
              options={SOURCES}
              onValueChange={(source: AgentSource) => void run(() => actions.setAgentAccounts({ codex: source }))}
            />
            <Account name="Team Codex" provider="codex" connected={!!team.codexAccount} email={team.codexAccount?.email}>
              <CodexSignIn settings={{ ...settings, codexAccount: team.codexAccount, codexSignIn: team.codexSignIn }} signOut />
            </Account>
          </SettingsGroup>
        </SettingsSection>
      )}
      <SettingsSection title="Your subscriptions" description="Your own, the same in every workspace. Only your workers use them.">
        <SettingsGroup>
          <OwnAccounts settings={settings} own={own} account="personal" />
          <DictationAccount settings={settings} />
        </SettingsGroup>
      </SettingsSection>
      <Machines settings={settings} />
    </SettingsSections>
  )
}

/** Every agent's sign-in in one place: a personal workspace's, or a team member's own (`account="personal"`). */
function OwnAccounts({ settings, own, account }: { settings: Settings; own: AgentAccounts['own'] | Settings; account?: AccountScope }) {
  const view = { ...settings, ...own }
  return (
    <>
      <Account name="Claude Code" provider="claude" connected={!!own.claudeToken}>
        <ClaudeToken connected={!!own.claudeToken} account={account} />
      </Account>
      {settings.codexHosted !== false && (
        <Account name="Codex" provider="codex" connected={!!own.codexAccount} email={own.codexAccount?.email}>
          <CodexSignIn settings={view} signOut account={account} />
        </Account>
      )}
      <Account name="Antigravity" provider="antigravity" connected={!!own.antigravityToken}>
        <AntigravitySignIn settings={view} signOut account={account} />
      </Account>
      {(account || settings.devinAvailable) && (
        <Account name="Devin" provider="devin" connected={!!own.devinReady}>
          <DevinSignIn connected={!!own.devinReady} account={account} />
        </Account>
      )}
    </>
  )
}

/**
 * Dictation (docs/dictation.md): what the reader's recordings run on. Included with the workspace's plan, their own Google API key
 * (which wins, and is theirs in every workspace), or not set up. Shown where the server offers dictation
 * (`Settings.dictation`).
 */
function DictationAccount({ settings }: { settings: Settings }) {
  const { actions } = useDorksClient()
  const [open, setOpen] = useState(false)
  const dictation = settings.dictation
  if (!dictation) return null
  const engine = dictationEngine(dictation)
  const action = engine === 'key' ? 'Manage' : engine === 'plan' ? 'Use your key' : 'Connect'
  const ready = engine === 'key' || engine === 'plan'
  return (
    <>
      <SettingsActionRow
        icon={MicFilledIcon}
        status={ready ? 'connected' : 'idle'}
        statusLabel={ready ? 'Ready' : 'Not set up'}
        label="Dictation"
        description={
          <span data-testid="dictation-status" data-state={engine}>
            {ENGINE_LABELS[engine]}
            {dictationEngine(dictation, browserSpeech()) === 'browser' && ` · Uses ${ENGINE_LABELS.browser.replace(/^T/, 't')}`}
          </span>
        }
        actionLabel={action}
        actionAriaLabel={`${action} for Dictation`}
        onAction={() => setOpen(true)}
      />
      <DictationKeyDialog open={open} onOpenChange={setOpen} connected={dictation.connected} included={engine === 'plan'} saveKey={actions.setDictationKey} />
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
      <SettingsActionRow
        icon={Mark}
        status={connected ? 'connected' : 'idle'}
        statusLabel={connected ? 'Connected' : 'Not signed in'}
        label={name}
        description={status}
        actionLabel={connected ? 'Manage' : 'Connect'}
        actionAriaLabel={connected ? `Manage ${name}` : `Connect ${name}`}
        onAction={() => setOpen(true)}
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
  const { run, pending } = usePending()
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
  const { run, pending } = usePending()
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
    </form>
  )
}
