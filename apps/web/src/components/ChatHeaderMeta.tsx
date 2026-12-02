import { CircleArrowRightIcon, CircleCheckIcon, CircleDashedIcon, CopyIcon, GitBranchIcon, ListChecksIcon, type LucideIcon } from 'lucide-react'
import type { SubscriptionView } from '@dorks/shared'
import { Button } from '@dorks/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@dorks/ui/dropdown-menu'
import { Logo, LOGOS } from '@dorks/ui/logo'
import { copyText } from '../lib/contextMenu'
import { openExternal } from '../lib/desktop'
import type { ProgressTask } from '../lib/progress'
import { BAR_BUTTON } from './PreviewBrowser'
import { PrIcon } from './PrStatus'
import type { DorkView } from './SessionChat'
import { Tip } from './Tip'

/**
 * The right side of the chat header: where the session works (its branch, with its repository a click away) and what it is tracking
 * (the agent's to-do list and the pull requests it watches). Each is one quiet button that opens a menu; nothing shows that the
 * session does not have.
 */
export function ChatHeaderMeta({ dork, tasks, subscriptions }: { dork: DorkView; tasks: readonly ProgressTask[]; subscriptions?: readonly SubscriptionView[] }) {
  const prs = trackedPrs(dork, subscriptions)
  return (
    <div className="flex min-w-0 shrink items-center gap-0.5">
      {dork.repo && dork.branch && <BranchMenu repo={dork.repo} branch={dork.branch} />}
      {(tasks.length > 0 || prs.length > 0) && <TrackingMenu tasks={tasks} prs={prs} />}
    </div>
  )
}

const META_BUTTON = `${BAR_BUTTON} h-[30px] w-auto! min-w-0 gap-1.5 px-2 text-sm font-normal`

function BranchMenu({ repo, branch }: { repo: string; branch: string }) {
  return (
    <DropdownMenu>
      <Tip label={repo}>
        <DropdownMenuTrigger render={<Button variant="ghost" size="sm" className={META_BUTTON} aria-label={`Branch ${branch} in ${repo}`} />}>
          <GitBranchIcon />
          <span className="max-w-44 truncate">{branch}</span>
        </DropdownMenuTrigger>
      </Tip>
      <DropdownMenuContent align="end">
        <DropdownMenuGroup>
          <DropdownMenuLabel>{repo}</DropdownMenuLabel>
          <DropdownMenuItem onClick={() => copyText(branch, 'Branch name copied')}>
            <CopyIcon />
            Copy branch name
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => openExternal(`https://github.com/${repo}`)}>
            <Logo {...LOGOS.github} className="size-4 shrink-0" />
            Open on GitHub
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

type TrackedPr = { url: string; repo: string; number: number; title?: string; state?: 'open' | 'merged' | 'closed'; subscribed: boolean }

/** The session's pull requests and the ones it is subscribed to, once each; the subscribed ones first. */
function trackedPrs(dork: DorkView, subscriptions: readonly SubscriptionView[] | undefined): TrackedPr[] {
  const byUrl = new Map<string, TrackedPr>()
  for (const s of subscriptions ?? []) {
    if (s.status === 'ended') continue
    byUrl.set(s.url, { url: s.url, repo: s.repo, number: s.number, title: s.title, state: s.state, subscribed: true })
  }
  for (const p of dork.prs ?? []) {
    if (!byUrl.has(p.url)) byUrl.set(p.url, { url: p.url, repo: p.repo, number: p.number, title: p.title, state: p.state, subscribed: false })
  }
  return [...byUrl.values()].sort((a, b) => Number(b.subscribed) - Number(a.subscribed))
}

const TASK_ICONS: Record<ProgressTask['status'], { icon: LucideIcon; className: string; label: string }> = {
  completed: { icon: CircleCheckIcon, className: 'fill-muted-foreground/70 text-popover', label: 'Done' },
  in_progress: { icon: CircleArrowRightIcon, className: 'fill-foreground text-popover', label: 'In progress' },
  pending: { icon: CircleDashedIcon, className: 'text-muted-foreground', label: 'To do' },
}

function TrackingMenu({ tasks, prs }: { tasks: readonly ProgressTask[]; prs: TrackedPr[] }) {
  const done = tasks.filter((t) => t.status === 'completed').length
  const open = prs.filter((p) => p.state !== 'merged' && p.state !== 'closed').length
  const summary = [tasks.length ? `${done} of ${tasks.length} to-dos done` : '', prs.length ? `${prs.length} pull request${prs.length === 1 ? '' : 's'}` : ''].filter(Boolean).join(', ')
  return (
    <DropdownMenu>
      <Tip label="To-dos and pull requests">
        <DropdownMenuTrigger render={<Button variant="ghost" size="sm" className={`${META_BUTTON} tabular-nums`} aria-label={summary} />}>
          <ListChecksIcon />
          {tasks.length > 0 ? (
            <span>
              {done}/{tasks.length}
            </span>
          ) : (
            <span>{open || prs.length}</span>
          )}
        </DropdownMenuTrigger>
      </Tip>
      <DropdownMenuContent align="end" className="max-w-96">
        {tasks.length > 0 && (
          <DropdownMenuGroup>
            <DropdownMenuLabel>
              To-dos {done}/{tasks.length}
            </DropdownMenuLabel>
            {tasks.map((task, i) => {
              const look = TASK_ICONS[task.status]
              return (
                <div key={i} data-task={task.status} className="flex min-h-7 min-w-0 items-center gap-2 px-2 text-sm">
                  <look.icon aria-label={look.label} className={`size-4 shrink-0 ${look.className}`} />
                  <span className={`min-w-0 truncate ${task.status === 'completed' ? 'text-muted-foreground line-through decoration-muted-foreground/60' : ''}`}>{task.content}</span>
                </div>
              )
            })}
          </DropdownMenuGroup>
        )}
        {tasks.length > 0 && prs.length > 0 && <DropdownMenuSeparator />}
        {prs.length > 0 && (
          <DropdownMenuGroup>
            <DropdownMenuLabel>Pull requests</DropdownMenuLabel>
            {prs.map((pr) => (
              <DropdownMenuItem key={pr.url} onClick={() => openExternal(pr.url)}>
                <PrIcon state={pr.state} className="size-4" />
                <span className="min-w-0 truncate">{pr.title ?? `${pr.repo}#${pr.number}`}</span>
                <span className="ms-auto shrink-0 ps-3 text-muted-foreground tabular-nums">
                  #{pr.number}
                  {pr.subscribed ? ' · Subscribed' : ''}
                </span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuGroup>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
