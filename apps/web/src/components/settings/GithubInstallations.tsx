import { useDorksClient } from '@dorks/client/react'
import { Button } from '@dorks/ui/button'
import { openExternal } from '../../lib/desktop'
import { authorizeGithub, connectGithub, useCloudGithub, useFinishGithubAuthorization } from '../../lib/githubApp'
import { usePending } from '../../lib/pending'
import { OwnerAvatar } from '../RepoAvatar'
import { SettingsButtonRow, SettingsGroup, SettingsRow, SettingsSection, SettingsSkeletonGroup } from './kit'

// Settings › Organization › GitHub installations, for an org Dorks runs in the cloud. Its own section: it is the org's, not an account
// an agent signs in with (those are on Connections).

/** An org Dorks runs in the cloud: the accounts the Dorks Agents app is installed on, and, for an admin, installing it on another. */
export function GithubInstallations() {
  const github = useCloudGithub()
  const { actions } = useDorksClient()
  const { run, pending } = usePending()
  useFinishGithubAuthorization(actions, !!github)
  if (!github)
    return (
      <SettingsSection title="GitHub installations">
        <SettingsSkeletonGroup rows={1} />
      </SettingsSection>
    )
  const installations = github.connection?.installations ?? []
  return (
    <SettingsSection title="GitHub installations">
      <SettingsGroup label="github installations">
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
          <SettingsRow
            label={installations.length ? 'Another account' : 'Connect GitHub'}
            control={
              <Button size="sm" variant={installations.length ? 'outline' : 'default'} disabled={pending} onClick={() => void run(() => connectGithub(actions, 'settings'))}>
                {installations.length ? 'Add account' : 'Connect'}
              </Button>
            }
          />
        )}
        {github.connection?.memberAccount !== undefined && (
          <SettingsButtonRow
            label="Your GitHub Account"
            description={github.connection.memberAccount ? `Committing and opening pull requests as @${github.connection.memberAccount}` : 'Use your GitHub account for commits and pull requests.'}
            actionLabel={github.connection.memberAccount ? 'Reconnect' : 'Authorize'}
            disabled={pending}
            onAction={() => void run(() => authorizeGithub(actions))}
          />
        )}
      </SettingsGroup>
    </SettingsSection>
  )
}
