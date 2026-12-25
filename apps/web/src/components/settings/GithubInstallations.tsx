import { useDorksClient } from '@dorks/client/react'
import { LOGOS, Logo } from '@dorks/ui/logo'
import { openExternal } from '../../lib/desktop'
import { authorizeGithub, connectGithub, useCloudGithub } from '../../lib/githubApp'
import { usePending } from '../../lib/pending'
import { OwnerAvatar } from '../RepoAvatar'
import { SettingsActionRow, SettingsGroup, SettingsLoadingGroup, SettingsSection } from './kit'

// Settings › Organization › GitHub installations, for an org Dorks runs in the cloud.

function GithubMark() {
  return <Logo {...LOGOS.github} />
}

/** An org Dorks runs in the cloud: the accounts the Dorks Agents app is installed on, and, for an admin, installing it on another. */
export function GithubInstallations() {
  const github = useCloudGithub()
  const { actions } = useDorksClient()
  const { run, pending } = usePending()
  if (!github)
    return (
      <SettingsSection title="GitHub installations">
        <SettingsLoadingGroup rows={1} />
      </SettingsSection>
    )
  const installations = github.connection?.installations ?? []
  const configured = !!github.connection?.configured
  const canConnect = github.admin && configured
  const connect = () => void run(() => connectGithub(actions, 'settings'))
  return (
    <SettingsSection title="GitHub installations">
      <SettingsGroup label="github installations">
        {installations.map((i) => (
          <SettingsActionRow
            key={i.id}
            icon={<OwnerAvatar owner={i.account} size={20} />}
            status={i.suspended ? 'warning' : 'connected'}
            statusLabel={i.suspended ? 'Suspended' : 'Connected'}
            label={i.account}
            description={i.suspended ? 'Suspended on GitHub' : i.accountType === 'Organization' ? 'Organization' : 'Account'}
            actionLabel={i.manageUrl ? 'Manage' : undefined}
            onAction={i.manageUrl ? () => openExternal(i.manageUrl!) : undefined}
          />
        ))}
        {!installations.length && (
          <SettingsActionRow
            icon={GithubMark}
            status="idle"
            statusLabel="Not connected"
            label="Dorks Agents app"
            description={github.connection && !configured ? 'Not set up on this Dorks Cloud server' : 'Not connected'}
            actionLabel={canConnect ? 'Connect' : undefined}
            actionVariant="primary"
            actionDisabled={pending}
            onAction={canConnect ? connect : undefined}
          />
        )}
        {installations.length > 0 && canConnect && (
          <SettingsActionRow
            icon={GithubMark}
            label="Another account"
            description="Install Dorks Agents on another GitHub account"
            actionLabel="Add account"
            actionDisabled={pending}
            onAction={connect}
          />
        )}
        {github.connection?.memberAccount !== undefined && <MemberGithubRow account={github.connection.memberAccount} pending={pending} onAuthorize={() => void run(() => authorizeGithub(actions))} />}
      </SettingsGroup>
    </SettingsSection>
  )
}

function MemberGithubRow({ account, pending, onAuthorize }: { account: string | null; pending: boolean; onAuthorize: () => void }) {
  return (
    <SettingsActionRow
      icon={GithubMark}
      status={account ? 'connected' : 'idle'}
      statusLabel={account ? 'Authorized' : 'Not authorized'}
      label="Your GitHub account"
      description={account ? `Commits and PRs as @${account}` : 'Use your GitHub account for commits and PRs'}
      actionLabel={account ? 'Reconnect' : 'Authorize'}
      actionDisabled={pending}
      onAction={onAuthorize}
    />
  )
}
