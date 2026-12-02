import type { ReactNode } from 'react'
import { BlocksIcon, CircleUserIcon, ClockIcon, CopyIcon, FolderIcon, GitBranchIcon, GitPullRequestIcon, ListIcon, type LucideIcon, PackageIcon, SparklesIcon, UsersIcon } from 'lucide-react'
import type { Person } from '@dorks/client'
import { useDorkProperties, useSubscriptions, useViewers } from '@dorks/client/react'
import type { DorkProperties, SubscriptionView } from '@dorks/shared'
import { Button } from '@dorks/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@dorks/ui/dropdown-menu'
import { Logo, LOGOS } from '@dorks/ui/logo'
import { copyText } from '../lib/contextMenu'
import { openExternal } from '../lib/desktop'
import { ago } from '../lib/time'
import { BAR_BUTTON } from './PreviewBrowser'
import { PrIcon } from './PrStatus'
import type { DorkView } from './SessionChat'
import { PersonAvatar, useTeamView } from './Teammates'
import { Tip } from './Tip'

/**
 * The chat's Properties, behind one icon in its header: who started it and who is in it, the pull requests it is subscribed to
 * and how each stands, where its agent works (repository, branch, checkout, build) and what it is given (MCP servers, skills).
 * The machine-side facts come from `GET /api/dorks/:id/properties` when the menu opens.
 */
export function ChatProperties({ dork }: { dork: DorkView }) {
  return (
    <DropdownMenu>
      <Tip label="Properties">
        <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" className={BAR_BUTTON} aria-label="Properties" />}>
          <ListIcon />
        </DropdownMenuTrigger>
      </Tip>
      <DropdownMenuContent align="end" className="w-72">
        <PropertiesList dork={dork} />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** Mounted only while the menu is open, so its reads happen then. */
function PropertiesList({ dork }: { dork: DorkView }) {
  const props = useDorkProperties(dork.id).data
  const subscriptions = (useSubscriptions(dork.id) ?? []).filter((s) => s.status !== 'ended')
  return (
    <DropdownMenuGroup>
      <DropdownMenuLabel>Properties</DropdownMenuLabel>
      <Static icon={CircleUserIcon} label="Created by">
        {dork.createdBy ? <PersonValue person={dork.createdBy} /> : 'You'}
      </Static>
      <Static icon={ClockIcon} label="Started">
        <span title={new Date(dork.createdAt).toLocaleString()}>{ago(dork.createdAt)}</span>
      </Static>
      <PeopleSub dork={dork} />
      <SubscriptionsSub subscriptions={subscriptions} />
      {dork.repo && <RepoSub repo={dork.repo} branch={dork.branch} />}
      {props?.workDir && <FolderSub path={props.workDir} local={dork.location === 'local'} />}
      {props?.build && (
        <Static icon={PackageIcon} label="Build">
          {props.build.name}
        </Static>
      )}
      {props && <McpSub servers={props.mcpServers} />}
      {props && props.skills.length > 0 && <SkillsSub skills={props.skills} />}
    </DropdownMenuGroup>
  )
}

/** A row that only says something: an icon, its name and the value at the end. */
function Static({ icon: Icon, label, children }: { icon: LucideIcon; label: string; children: ReactNode }) {
  return (
    <div className="flex h-[30px] min-w-0 items-center gap-2 px-2 text-sm text-foreground/75">
      <Icon aria-hidden className="size-3.5 shrink-0" />
      <span className="shrink-0">{label}</span>
      <span className="ms-auto flex min-w-0 items-center gap-1.5 truncate ps-3 text-muted-foreground">{children}</span>
    </div>
  )
}

function PersonValue({ person }: { person: Person }) {
  return (
    <>
      <PersonAvatar person={person} size="xs" />
      <span className="truncate">{person.name}</span>
    </>
  )
}

/** A row that opens a list: an icon, its name, a count or value, then the chevron. */
function SubRow({ icon: Icon, label, value, children }: { icon: LucideIcon | (() => ReactNode); label: string; value?: ReactNode; children: ReactNode }) {
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <Icon />
        <span className="flex-1">{label}</span>
        {value !== undefined && <span className="max-w-36 truncate ps-3 text-muted-foreground tabular-nums">{value}</span>}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="max-w-96 min-w-56">{children}</DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}

/** In a team org: who started the chat, who was added, and who has it open right now. */
function PeopleSub({ dork }: { dork: DorkView }) {
  const { team, isSelf } = useTeamView()
  const viewers = useViewers(dork.id)
  if (!team) return null
  const here = new Set(viewers.map((v) => v.id))
  const seen = new Set<string>()
  const people = [...(dork.createdBy ? [dork.createdBy] : []), ...(dork.people ?? []), ...viewers].filter((p) => !seen.has(p.id) && seen.add(p.id))
  const role = (p: Person) => (p.id === dork.createdBy?.id ? 'Started it' : dork.people?.some((x) => x.id === p.id) ? 'Added' : 'Viewing')
  return (
    <SubRow icon={UsersIcon} label="People" value={`${here.size} of ${people.length} here`}>
      <DropdownMenuGroup>
        <DropdownMenuLabel>In this chat</DropdownMenuLabel>
        {people.map((p) => (
          <div key={p.id} className="flex min-h-7 min-w-0 items-center gap-2 px-2 text-sm">
            <PersonAvatar person={p} size="xs" className={here.has(p.id) ? '' : 'opacity-45 grayscale'} />
            <span className="min-w-0 truncate">
              {p.name}
              {isSelf(p.id) ? ' (you)' : ''}
            </span>
            <span className="ms-auto shrink-0 ps-3 text-muted-foreground">{here.has(p.id) ? `${role(p)} · Here now` : role(p)}</span>
          </div>
        ))}
      </DropdownMenuGroup>
    </SubRow>
  )
}

const CI: Record<SubscriptionView['ci'], string> = { unknown: '', pending: 'CI running', passing: 'CI passing', failing: 'CI failing' }
const REVIEW: Record<SubscriptionView['review'], string> = { none: '', commented: 'Commented', changes_requested: 'Changes requested', approved: 'Approved' }
const SOURCE: Record<SubscriptionView['source'], string> = { auto: 'Opened here', agent: 'Agent subscribed', user: 'You subscribed' }

/** The pull requests this chat is subscribed to and how each stands: CI, review, conflicts, and whether this chat leads it. */
function SubscriptionsSub({ subscriptions }: { subscriptions: SubscriptionView[] }) {
  if (!subscriptions.length)
    return (
      <Static icon={GitPullRequestIcon} label="Subscriptions">
        None
      </Static>
    )
  return (
    <SubRow icon={GitPullRequestIcon} label="Subscriptions" value={subscriptions.length}>
      <DropdownMenuGroup>
        <DropdownMenuLabel>Woken by these pull requests</DropdownMenuLabel>
        {subscriptions.map((s) => {
          const status = [
            s.status === 'stalled' ? 'Stalled after CI fixes' : CI[s.ci],
            REVIEW[s.review],
            s.mergeable === false ? 'Conflicts' : '',
            s.lead === false ? `Watching${s.leadChat?.title ? `, led by ${s.leadChat.title}` : ''}` : SOURCE[s.source],
          ].filter(Boolean)
          return (
            <DropdownMenuItem key={s.url} onClick={() => openExternal(s.url)} className="h-auto py-1.5">
              <PrIcon state={s.state} className="size-4 self-start" />
              <span className="flex min-w-0 flex-col">
                <span className="truncate">
                  {s.title ?? `${s.repo}#${s.number}`} <span className="text-muted-foreground tabular-nums">#{s.number}</span>
                </span>
                <span className="truncate text-xs text-muted-foreground">{status.join(' · ')}</span>
              </span>
            </DropdownMenuItem>
          )
        })}
      </DropdownMenuGroup>
    </SubRow>
  )
}

function RepoSub({ repo, branch }: { repo: string; branch: string }) {
  return (
    <SubRow icon={GitBranchIcon} label="Branch" value={branch}>
      <DropdownMenuGroup>
        <DropdownMenuLabel>{repo}</DropdownMenuLabel>
        <DropdownMenuItem onClick={() => copyText(branch, 'Branch name copied')}>
          <CopyIcon />
          Copy branch name
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => openExternal(`https://github.com/${repo}/tree/${branch}`)}>
          <Logo {...LOGOS.github} className="size-4 shrink-0" />
          Open branch on GitHub
        </DropdownMenuItem>
      </DropdownMenuGroup>
    </SubRow>
  )
}

/** The session's checkout: on this computer for a local chat, in the sandbox otherwise. */
function FolderSub({ path, local }: { path: string; local: boolean }) {
  return (
    <SubRow icon={FolderIcon} label="Folder" value={path.split('/').pop()}>
      <DropdownMenuGroup>
        <DropdownMenuLabel>{local ? 'On this computer' : 'In the sandbox'}</DropdownMenuLabel>
        <div className="px-2 py-1 font-mono text-xs break-all text-muted-foreground">{path}</div>
        <DropdownMenuItem onClick={() => copyText(path, 'Path copied')}>
          <CopyIcon />
          Copy path
        </DropdownMenuItem>
      </DropdownMenuGroup>
    </SubRow>
  )
}

function McpSub({ servers }: { servers: DorkProperties['mcpServers'] }) {
  const connected = servers.filter((s) => !s.signedOut).length
  return (
    <SubRow icon={BlocksIcon} label="MCP servers" value={connected}>
      <DropdownMenuGroup>
        <DropdownMenuLabel>Given to the agent</DropdownMenuLabel>
        {servers.map((s) => (
          <div key={s.name} className="flex min-h-7 min-w-0 items-center gap-2 px-2 text-sm">
            <span className={`size-1.5 shrink-0 rounded-full ${s.signedOut ? 'bg-muted-foreground/40' : 'bg-emerald-500'}`} aria-hidden />
            <span className={`min-w-0 truncate font-mono text-xs ${s.signedOut ? 'text-muted-foreground' : ''}`}>{s.name}</span>
            <span className="ms-auto shrink-0 ps-3 text-muted-foreground">{s.builtIn ? 'Built in' : s.signedOut ? 'Needs sign-in' : s.transport === 'http' ? 'HTTP' : 'Command'}</span>
          </div>
        ))}
      </DropdownMenuGroup>
    </SubRow>
  )
}

function SkillsSub({ skills }: { skills: string[] }) {
  return (
    <SubRow icon={SparklesIcon} label="Skills" value={skills.length}>
      <DropdownMenuGroup>
        <DropdownMenuLabel>Installed for every session</DropdownMenuLabel>
        {skills.map((s) => (
          <div key={s} className="flex min-h-7 min-w-0 items-center px-2 font-mono text-xs">
            <span className="truncate">{s}</span>
          </div>
        ))}
      </DropdownMenuGroup>
    </SubRow>
  )
}
