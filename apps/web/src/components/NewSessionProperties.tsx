import { useGithubRepos } from '@dorks/client/react'
import { UserAvatar } from './AccountMenu'
import { useCloudPlace } from './CloudPlace'

/** The owner's avatar, as the sidebar's own ball shows it. */
function OwnAvatar({ size }: { size: 16 | 40 }) {
  const login = useGithubRepos()?.login
  const picture = useCloudPlace()?.cloud?.user?.image
  return <UserAvatar login={login} src={picture} size={size} />
}

/** New session's page icon, at the column's left edge: the owner's avatar. */
export function NewSessionBall() {
  return (
    <span data-testid="new-session-ball" className="flex size-10 items-center justify-center">
      <OwnAvatar size={40} />
    </span>
  )
}
