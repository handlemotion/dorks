import { useNavigate } from '@tanstack/react-router'
import { ChevronDownIcon } from 'lucide-react'
import { useDorks, useGithubRepos } from '@dorks/client/react'
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@dorks/ui/dropdown-menu'
import { UserAvatar } from './AccountMenu'
import { useCloudPlace } from './CloudPlace'
import { WorkerFace } from './DorkFace'
import { faceRestState } from './DorkIcon'
import { faceSeedOf } from '../lib/faceSeed'
import { isDork } from '../lib/screenKind'

/** The dork a New session starts in: its face and name. */
export type ParentDork = { id: string; title: string; state?: Parameters<typeof faceRestState>[0] } & Parameters<typeof faceSeedOf>[0]

/** The owner's avatar, as the sidebar's own ball shows it. */
function OwnAvatar({ size }: { size: 16 | 40 }) {
  const login = useGithubRepos()?.login
  const picture = useCloudPlace()?.cloud?.user?.image
  return <UserAvatar login={login} src={picture} size={size} />
}

/** New session's page icon, at the column's left edge: the dork's face it starts in, else the owner's avatar for a session of their own. */
export function NewSessionBall({ parent }: { parent?: ParentDork }) {
  return (
    <span data-testid="new-session-ball" className="flex size-10 items-center justify-center">
      {parent ? <WorkerFace state={faceRestState(parent.state)} id={faceSeedOf(parent)} size={40} label={parent.title} /> : <OwnAvatar size={40} />}
    </span>
  )
}

/** The Orchestrator property: which orchestrator the worker starts under (optional); picking another reopens New worker in it. */
export function NewSessionDorkPill({ parent }: { parent?: ParentDork }) {
  const dorks = (useDorks(false) ?? []).filter(isDork)
  const navigate = useNavigate()
  const pick = (id: string) => void navigate({ to: '/dorks', search: id ? { parent: id } : {} })
  if (dorks.length === 0 && !parent) return null
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<button type="button" aria-label={`Orchestrator: ${parent?.title ?? 'none'}`} data-testid="new-session-dork" className="flex min-w-0 items-center gap-1.5" />}>
        {parent ? <WorkerFace state={faceRestState(parent.state)} id={faceSeedOf(parent)} size={16} label="" /> : <OwnAvatar size={16} />}
        <span className="max-w-40 truncate">{parent?.title ?? 'No orchestrator'}</span>
        <ChevronDownIcon className="size-3.5 text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-56">
        <DropdownMenuRadioGroup value={parent?.id ?? ''} onValueChange={(v) => pick(String(v))}>
          <DropdownMenuRadioItem value="">
            <OwnAvatar size={16} />
            <span className="truncate">No orchestrator</span>
          </DropdownMenuRadioItem>
          {dorks.map((d) => (
            <DropdownMenuRadioItem key={d.id} value={d.id}>
              <WorkerFace state={faceRestState(d.state)} id={faceSeedOf(d)} size={16} label="" />
              <span className="truncate">{d.title}</span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
