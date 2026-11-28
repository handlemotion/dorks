import { useState } from 'react'
import { useTheme } from 'next-themes'
import { lazyIsland } from '../../effect/lazyIsland'
import type { Theme } from '../../effect/settings/AppearancePage'
import type { GithubRepos, Settings } from '@dorks/client'
import { useDorksClient, useGithubRepos } from '@dorks/client/react'
import { Button } from '@dorks/ui/button'
import { GH_LOGIN_COMMAND, GH_ORG_ACCESS_URL, githubProblem, missingScopesText, scopeFixCommand } from '../../lib/github'
import { usePending } from '../../lib/pending'
import { AntigravitySignIn, ClaudeSignIn, CodexSignIn } from '../AntigravitySignIn'
import { useSettingsAccess } from './access'
import { OwnerAvatar } from '../RepoAvatar'
import { SettingsButtonRow, SettingsGroup, SettingsGroupBody, SettingsInputRow, SettingsRow, SettingsSection, SettingsSections, SettingsStatus, SettingsValueRow } from './kit'

// The person's own pages: how the app looks, the AI accounts the agents run on, and the GitHub account they act as. Token fields are
// write-only: the server only says whether one is stored, and the input is cleared after saving.

const THEMES: readonly Theme[] = ['system', 'light', 'dark']

const AppearancePageIsland = lazyIsland(() => import('../../effect/islands').then((m) => m.AppearancePageIsland))

/** Appearance is drawn by Effect UI (effect/settings/AppearancePage.ts); React keeps the theme (next-themes) and hands it over. */
export function AppearancePage() {
  const { theme, setTheme } = useTheme()
  const current = THEMES.find((t) => t === theme) ?? 'system'
  return <AppearancePageIsland props={{ theme: current }} onEvent={(event) => setTheme(event.theme)} />
}

export function AgentsPage({ settings }: { settings: Settings }) {
  // Sign-ins never cross the relay: on another server, Antigravity's is left out.
  const { remote } = useSettingsAccess()
  return (
    <SettingsSections>
      <ClaudeSection settings={settings} />
      {!remote && <AntigravitySection settings={settings} />}
      <CodexSection settings={settings} remote={!!remote} />
    </SettingsSections>
  )
}

function ClaudeSection({ settings }: { settings: Settings }) {
  const { actions } = useDorksClient()
  const [token, setToken] = useState('')
  const [saved, setSaved] = useState(false)
  const { run, pending, error } = usePending()
  return (
    <SettingsSection title="Claude Code">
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
          label="Token"
          description={settings.claudeToken ? 'Saved' : 'Not set'}
          aria-label="claude token"
          type="password"
          autoComplete="off"
          placeholder={settings.claudeToken ? 'Replace the token' : 'sk-ant-oat01-…'}
          value={token}
          onChange={(e) => setToken(e.target.value)}
          trailing={
            <Button type="submit" size="sm" disabled={pending || !token.trim()}>
              Save token
            </Button>
          }
        />
        <SettingsGroupBody>
          {!settings.claudeToken && <ClaudeSignIn settings={settings} />}
          <p>
            {settings.claudeToken ? 'From' : 'Or paste one from'} <code>claude setup-token</code>
          </p>
        </SettingsGroupBody>
      </SettingsGroup>
      <SettingsStatus saved={saved} error={error} />
    </SettingsSection>
  )
}

/** Antigravity (Google's agy CLI): one Google sign-in, kept encrypted on the server (services/antigravitySignIn.ts). */
function AntigravitySection({ settings }: { settings: Settings }) {
  return (
    <SettingsSection title="Antigravity" description="Gemini and the other models your Google AI plan includes.">
      <SettingsGroup label="antigravity sign-in">
        <SettingsGroupBody>
          <div className="flex items-center justify-between gap-3">
            <p>{settings.antigravityToken ? 'Signed in with Google' : 'Not signed in'}</p>
            <AntigravitySignIn settings={settings} signOut />
          </div>
        </SettingsGroupBody>
      </SettingsGroup>
    </SettingsSection>
  )
}

/**
 * Codex: Dorks' own ChatGPT sign-in, kept by the Codex CLI on the server's computer (services/codexSignIn.ts); sandboxes get only
 * short-lived access tokens from it. The sign-in runs on that computer, so a remote client only sees whether it is there.
 */
function CodexSection({ settings, remote }: { settings: Settings; remote?: boolean }) {
  const status = settings.codexAccount ? `Signed in with ChatGPT${settings.codexAccount.email ? ` as ${settings.codexAccount.email}` : ''}` : 'Not signed in'
  return (
    <SettingsSection title="Codex" description="GPT models through your ChatGPT plan.">
      <SettingsGroup label="codex sign-in">
        <SettingsGroupBody>
          <div className="flex items-center justify-between gap-3">
            <p>{remote && !settings.codexAccount ? `${status}. Sign in on the computer that runs Dorks.` : status}</p>
            {!remote && <CodexSignIn settings={settings} signOut />}
          </div>
        </SettingsGroupBody>
      </SettingsGroup>
    </SettingsSection>
  )
}

export function GithubPage({ settings }: { settings: Settings }) {
  const { actions } = useDorksClient()
  const github = useGithubRepos()
  const [saved, setSaved] = useState(false)
  const { run, pending, error } = usePending()
  const act = (fn: () => Promise<void>) => {
    setSaved(false)
    void run(async () => {
      await fn()
      setSaved(true)
    })
  }
  const { configured } = settings.github
  const problem = configured ? githubProblem(github) : null
  const signedInAs = !configured ? 'Not connected' : problem ? 'Not working' : (github?.login ?? settings.github.login ?? 'Checking…')
  const check = configured && (
    <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => act(actions.refreshGithub)}>
      Check again
    </Button>
  )
  return (
    <SettingsSections>
      <SettingsSection title="Account" actions={check}>
        <SettingsGroup>
          <SettingsValueRow label="Signed in as" value={signedInAs} tone={configured && !problem ? 'default' : 'muted'} valueTestId="github-status" />
          <SettingsButtonRow
            label="GitHub CLI"
            description={configured ? GH_CONNECTED : GH_CONNECT}
            actionLabel={configured ? 'Disconnect' : 'Connect'}
            variant={configured ? 'outline' : 'default'}
            disabled={pending}
            onAction={() => act(() => actions.updateSettings({ githubConnected: !configured }))}
          />
          {(problem || !configured) && (
            <SettingsGroupBody>
              <p>
                {problem && <>{problem} </>}
                To sign in, run <code>{GH_LOGIN_COMMAND}</code> in a terminal{configured ? ', then check again' : ''}.
              </p>
            </SettingsGroupBody>
          )}
        </SettingsGroup>
        <SettingsStatus saved={saved} error={error} />
      </SettingsSection>
      {configured && !problem && github && <GithubOrganizations github={github} />}
    </SettingsSections>
  )
}

const GH_CONNECT = 'Agents act as your gh login'
const GH_CONNECTED = 'Read live from gh'

/** The GitHub CLI login's organizations, how to add one it cannot see, and the scopes it lacks. */
function GithubOrganizations({ github }: { github: GithubRepos }) {
  const missing = github.auth.missingScopes
  return (
    <SettingsSection title="Organizations">
      <SettingsGroup>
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
        {!github.orgs.length && <SettingsRow label="No organizations" />}
        <SettingsButtonRow
          label="Missing an organization?"
          description="Grant gh access to it on GitHub"
          actionLabel="Grant access"
          onAction={() => window.open(GH_ORG_ACCESS_URL, '_blank', 'noopener')}
        />
        {missing.length > 0 && (
          <SettingsGroupBody>
            <p>
              {missingScopesText(missing)} Run <code>{scopeFixCommand(missing)}</code>, then check again.
            </p>
          </SettingsGroupBody>
        )}
      </SettingsGroup>
    </SettingsSection>
  )
}
