import { useState } from 'react'
import type { GithubRepos, Settings } from '@dorks/client'
import { useDorksClient, useGithubRepos } from '@dorks/client/react'
import { Button } from '@dorks/ui/button'
import { saveBoat } from '../../lib/boat'
import { openExternal } from '../../lib/desktop'
import { GH_LOGIN_COMMAND, GH_ORG_ACCESS_URL, githubProblem, missingScopesText, scopeFixCommand } from '../../lib/github'
import { connectGithub, useCloudGithub } from '../../lib/githubApp'
import { isFree } from '../../lib/onboarding'
import { usePending } from '../../lib/pending'
import { AntigravitySignIn, ClaudeSignIn, CodexSignIn } from '../AntigravitySignIn'
import { useIsTeamOrg } from '../CloudPlace'
import { OwnerAvatar } from '../RepoAvatar'
import {
  SettingsButtonRow,
  SettingsGroup,
  SettingsGroupBody,
  SettingsGroupFooter,
  SettingsInputRow,
  SettingsRow,
  SettingsSection,
  SettingsSections,
  SettingsSkeletonGroup,
  SETTINGS_TONE,
  SettingsStatus,
  SettingsValueRow,
} from './kit'
import { useSettingsWhere } from './pages'

// Settings › Connections: the accounts the workspace's agents work with. AI accounts (Dorks' sign-ins where sessions run in sandboxes;
// on Dorks Free each agent uses its CLI's own login on this Mac), GitHub (the GitHub CLI's login on this computer, or the Dorks Agents
// app for an org Dorks runs in the cloud), Boat where sessions run in sandboxes, and Sentry for a team's automations. Token fields are
// write-only: the server only says whether one is stored, and the input is cleared after saving.

export function ConnectionsPage({ settings }: { settings: Settings }) {
  const where = useSettingsWhere()
  const team = useIsTeamOrg()
  const free = isFree(settings)
  return (
    <SettingsSections>
      {free ? <CliLogins /> : <AiAccounts settings={settings} remote={where === 'remote'} />}
      {where === 'cloud' ? <GithubApp /> : where === 'home' && <GithubCli settings={settings} />}
      {!free && <Boat settings={settings} />}
      {team && <Sentry settings={settings} />}
    </SettingsSections>
  )
}

// ---------------------------------------------------------------- AI accounts

const signedIn = (yes: boolean, as?: string | null) => <span className={yes ? SETTINGS_TONE.default : SETTINGS_TONE.muted}>{yes ? `Signed in${as ? ` as ${as}` : ''}` : 'Not signed in'}</span>

function AiAccounts({ settings, remote }: { settings: Settings; remote: boolean }) {
  const { actions } = useDorksClient()
  const [token, setToken] = useState('')
  const [saved, setSaved] = useState(false)
  const { run, pending, error } = usePending()
  return (
    <SettingsSection title="AI accounts">
      <SettingsGroup label="ai accounts">
        <SettingsRow label="Claude Code" description={signedIn(!!settings.claudeToken)} control={!remote && <ClaudeSignIn settings={settings} />} />
        <SettingsRow
          label="Codex"
          description={signedIn(!!settings.codexAccount, settings.codexAccount?.email)}
          control={remote ? !settings.codexAccount && <span className="text-xs text-muted-foreground">Sign in on the computer that runs Dorks</span> : <CodexSignIn settings={settings} signOut />}
        />
        {/* Sign-ins never cross the relay: on another server, Antigravity's is left out. */}
        {!remote && <SettingsRow label="Antigravity" description={signedIn(!!settings.antigravityToken)} control={<AntigravitySignIn settings={settings} signOut />} />}
      </SettingsGroup>
      <SettingsGroup
        label="claude token"
        onSubmit={() => {
          setSaved(false)
          void run(async () => {
            await actions.updateSettings({ claudeToken: token.trim() })
            setToken('')
            setSaved(true)
          })
        }}
      >
        <SettingsInputRow
          id="claude-token"
          label="Claude token"
          description={
            <>
              From <code>claude setup-token</code>
            </>
          }
          aria-label="claude token"
          type="password"
          autoComplete="off"
          placeholder={settings.claudeToken ? 'Replace the token' : 'sk-ant-oat01-…'}
          value={token}
          onChange={(e) => setToken(e.target.value)}
          trailing={
            <Button type="submit" size="sm" variant="outline" disabled={pending || !token.trim()}>
              Save
            </Button>
          }
        />
      </SettingsGroup>
      <SettingsStatus saved={saved} error={error} />
    </SettingsSection>
  )
}

/** Dorks Free: chats run on this Mac, and each agent uses its own CLI's login there (docs/local-dorks.md). */
function CliLogins() {
  const rows = [
    { label: 'Claude Code', command: 'claude /login' },
    { label: 'Codex', command: 'codex login' },
    { label: 'Antigravity', command: 'agy' },
  ]
  return (
    <SettingsSection title="AI accounts">
      <SettingsGroup label="ai accounts">
        {rows.map((r) => (
          <SettingsValueRow key={r.label} label={r.label} value={r.command} mono tone="muted" />
        ))}
        <SettingsGroupBody>Agents use their own CLI’s login on this computer.</SettingsGroupBody>
      </SettingsGroup>
    </SettingsSection>
  )
}

// ---------------------------------------------------------------- GitHub

/** This computer's GitHub CLI login, its organizations, and the scopes it lacks. */
function GithubCli({ settings }: { settings: Settings }) {
  const { actions } = useDorksClient()
  const github = useGithubRepos()
  const { run, pending, error } = usePending()
  const { configured } = settings.github
  const problem = configured ? githubProblem(github) : null
  const login = github?.login ?? settings.github.login
  return (
    <SettingsSection
      title="GitHub"
      actions={
        configured && (
          <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => void run(actions.refreshGithub)}>
            Check again
          </Button>
        )
      }
    >
      <SettingsGroup label="github">
        <SettingsRow
          label="GitHub CLI"
          description={!configured ? 'Not connected' : problem ? 'Not working' : login ? `Signed in as ${login}` : 'Connected'}
          control={
            <Button
              type="button"
              size="sm"
              variant={configured ? 'destructive' : 'default'}
              disabled={pending}
              onClick={() => void run(() => actions.updateSettings({ githubConnected: !configured }))}
            >
              {configured ? 'Disconnect' : 'Connect'}
            </Button>
          }
        />
        {(problem || !configured) && (
          <SettingsGroupBody>
            <p>
              {problem && <>{problem} </>}
              Sign in with <code>{GH_LOGIN_COMMAND}</code> in a terminal{configured ? ', then check again' : ''}.
            </p>
          </SettingsGroupBody>
        )}
      </SettingsGroup>
      {configured && !problem && (github ? <GithubOrganizations github={github} /> : <SettingsSkeletonGroup rows={2} />)}
      <SettingsStatus error={error} />
    </SettingsSection>
  )
}

function GithubOrganizations({ github }: { github: GithubRepos }) {
  const missing = github.auth.missingScopes
  return (
    <SettingsGroup label="github organizations">
      {github.orgs.map((org) => (
        <SettingsRow
          key={org}
          label={
            <span className="flex min-w-0 items-center gap-2">
              <OwnerAvatar owner={org} />
              <span className="truncate">{org}</span>
            </span>
          }
        />
      ))}
      <SettingsButtonRow label={github.orgs.length ? 'Missing an organization?' : 'No organizations'} actionLabel="Grant access" onAction={() => openExternal(GH_ORG_ACCESS_URL)} />
      {missing.length > 0 && (
        <SettingsGroupBody>
          <p>
            {missingScopesText(missing)} Run <code>{scopeFixCommand(missing)}</code>, then check again.
          </p>
        </SettingsGroupBody>
      )}
    </SettingsGroup>
  )
}

/** An org Dorks runs in the cloud: the accounts the Dorks Agents app is installed on, and, for an admin, installing it on another. */
function GithubApp() {
  const github = useCloudGithub()
  const { actions } = useDorksClient()
  const { run, pending, error } = usePending()
  if (!github)
    return (
      <SettingsSection title="GitHub">
        <SettingsSkeletonGroup rows={1} />
      </SettingsSection>
    )
  const installations = github.connection?.installations ?? []
  return (
    <SettingsSection title="GitHub">
      <SettingsGroup label="github">
        {installations.map((i) => (
          <SettingsRow
            key={i.id}
            label={
              <span className="inline-flex items-center gap-2">
                <OwnerAvatar owner={i.account} />
                {i.account}
              </span>
            }
            description={i.suspended ? 'Suspended on GitHub' : i.accountType === 'Organization' ? 'Organization' : 'Account'}
            control={
              i.manageUrl && (
                <Button size="sm" variant="outline" onClick={() => openExternal(i.manageUrl!)}>
                  Manage
                </Button>
              )
            }
          />
        ))}
        {!installations.length && <SettingsRow label="Dorks Agents app" description={github.connection && !github.connection.configured ? 'Not set up on this Dorks Cloud server' : 'Not connected'} />}
        {github.admin && github.connection?.configured && (
          <SettingsGroupFooter
            action={
              <Button size="sm" variant={installations.length ? 'outline' : 'default'} disabled={pending} onClick={() => void run(() => connectGithub(actions, 'settings'))}>
                {installations.length ? 'Add account' : 'Connect GitHub'}
              </Button>
            }
          >
            Sessions work in the repositories the app can reach.
          </SettingsGroupFooter>
        )}
      </SettingsGroup>
      <SettingsStatus error={error} />
    </SettingsSection>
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
  const [org, setOrg] = useState(settings.boatOrg ?? '')
  const [saved, setSaved] = useState(false)
  const [waiting, setWaiting] = useState(false)
  const { run, pending, error } = usePending()
  const signIn = usePending()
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
                  variant="destructive"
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
      <SettingsGroup
        label="boat account"
        onSubmit={() => {
          setSaved(false)
          void run(async () => {
            await saveBoat(actions, key.trim(), org.trim(), settings.boatOrg)
            setKey('')
            setSaved(true)
          })
        }}
      >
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
        <SettingsInputRow
          id="boat-org"
          label="Organization"
          description="Optional"
          aria-label="boat organization"
          autoComplete="off"
          placeholder="Personal wallet"
          value={org}
          onChange={(e) => setOrg(e.target.value)}
        />
        <SettingsGroupFooter
          action={
            <Button type="submit" size="sm" disabled={pending || (!key && !keySaved)}>
              {pending ? 'Saving…' : 'Save'}
            </Button>
          }
        >
          Needs access to create, use and delete sandboxes.
        </SettingsGroupFooter>
      </SettingsGroup>
      <SettingsStatus saved={saved} error={error} />
    </SettingsSection>
  )
}

// ---------------------------------------------------------------- Sentry

/** Sentry, for automations' Sentry triggers: a personal token (write-only, checked with Sentry on save), the organization, a self-hosted URL. */
function Sentry({ settings }: { settings: Settings }) {
  const { actions } = useDorksClient()
  const sentry = settings.sentry ?? { connected: false, org: null, url: null }
  const [token, setToken] = useState('')
  const [org, setOrg] = useState(sentry.org ?? '')
  const [url, setUrl] = useState(sentry.url ?? '')
  const [saved, setSaved] = useState(false)
  const { run, pending, error } = usePending()
  return (
    <SettingsSection title="Sentry">
      <SettingsGroup
        label="sentry account"
        onSubmit={() => {
          setSaved(false)
          void run(async () => {
            await actions.updateSettings({ ...(token.trim() ? { sentryToken: token.trim() } : {}), sentryOrg: org.trim(), sentryUrl: url.trim() })
            setToken('')
            setSaved(true)
          })
        }}
      >
        <SettingsInputRow
          id="sentry-token"
          label="Auth token"
          description={sentry.connected ? 'Saved' : 'Not set'}
          aria-label="sentry auth token"
          type="password"
          autoComplete="off"
          placeholder={sentry.connected ? 'Replace the token' : 'sntryu_…'}
          value={token}
          onChange={(e) => setToken(e.target.value)}
        />
        <SettingsInputRow id="sentry-org" label="Organization" aria-label="sentry organization" autoComplete="off" placeholder="my-company" value={org} onChange={(e) => setOrg(e.target.value)} />
        <SettingsInputRow
          id="sentry-url"
          label="Sentry URL"
          description="Self-hosted only"
          aria-label="sentry url"
          autoComplete="off"
          placeholder="https://sentry.io"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
        />
        <SettingsGroupFooter
          action={
            <>
              {sentry.connected && (
                <Button
                  type="button"
                  size="sm"
                  variant="destructive"
                  disabled={pending}
                  onClick={() =>
                    void run(async () => {
                      setSaved(false)
                      await actions.updateSettings({ sentryToken: '' })
                      setSaved(true)
                    })
                  }
                >
                  Disconnect
                </Button>
              )}
              <Button type="submit" size="sm" disabled={pending || !org.trim() || (!token.trim() && !sentry.connected)}>
                {pending ? 'Saving…' : 'Save'}
              </Button>
            </>
          }
        >
          Scopes: org:read, project:read, event:read.
        </SettingsGroupFooter>
      </SettingsGroup>
      <SettingsStatus saved={saved} error={error} />
    </SettingsSection>
  )
}
