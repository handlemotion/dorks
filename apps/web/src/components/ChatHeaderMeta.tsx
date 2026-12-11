import type { ReactNode } from 'react'
import { CircleArrowRightIcon, CircleCheckIcon, CircleDashedIcon, ListChecksIcon, type LucideIcon } from 'lucide-react'
import type { SubscriptionView } from '@dorks/shared'
import { Logo, LOGOS } from '@dorks/ui/logo'
import { Button } from '@dorks/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuLabel, DropdownMenuTrigger } from '@dorks/ui/dropdown-menu'
import { openExternal } from '../lib/desktop'
import type { SentryIssue } from '../lib/chatSummary'
import type { ProgressTask } from '../lib/progress'
import { BAR_BUTTON } from './PreviewBrowser'
import type { DorkView } from './SessionChat'
import { Tip } from './Tip'
import { ChatProperties } from './ChatProperties'

/**
 * The right side of the chat header: what the session is linked to as compact icon and label chips (each pull request it opened or
 * watches, the Sentry issue it was started on), then its to-do list and its Properties (who is in it, where it works, what its agent
 * is given). Each chip opens its page; the rest are one quiet button that opens a menu.
 */
export function ChatHeaderMeta({ dork, tasks, subscriptions, issue }: { dork: DorkView; tasks: readonly ProgressTask[]; subscriptions?: readonly SubscriptionView[]; issue?: SentryIssue }) {
  const prs = trackedPrs(dork, subscriptions)
  return (
    <div className="flex min-w-0 shrink items-center gap-0.5">
      {prs.map((pr) => (
        <LinkChip
          key={pr.url}
          url={pr.url}
          label={`#${pr.number}`}
          title={`${pr.title ?? `${pr.repo}#${pr.number}`}${pr.state ? ` · ${pr.state}` : ''}${pr.subscribed ? ' · Subscribed' : ''}`}
          icon={<Logo {...LOGOS.github} className="size-3.5" />}
        />
      ))}
      {issue && <LinkChip url={issue.url} label={issue.id} title={`Sentry issue ${issue.id}`} icon={<SentryMark />} />}
      {tasks.length > 0 && <TasksMenu tasks={tasks} />}
      <ChatProperties dork={dork} />
    </div>
  )
}

/** One linked item: its brand mark and a short label, opening it in the browser. */
export function LinkChip({ url, label, title, icon }: { url: string; label: string; title: string; icon: ReactNode }) {
  return (
    <Tip label={title}>
      <Button variant="ghost" size="sm" className={`${META_BUTTON} tabular-nums`} aria-label={title} onClick={() => openExternal(url)}>
        {icon}
        <span>{label}</span>
      </Button>
    </Tip>
  )
}

/** Sentry's mark, drawn in the text colour. */
export function SentryMark() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden className="size-3.5 shrink-0" fill="currentColor">
      <path d="M13.91 2.505c-.873-1.448-2.972-1.448-3.844 0L6.904 7.92a15.478 15.478 0 0 1 8.53 12.811h-2.221A13.301 13.301 0 0 0 5.784 9.814l-2.926 5.06a7.65 7.65 0 0 1 4.435 5.848H2.194a.365.365 0 0 1-.298-.534l1.413-2.402a5.16 5.16 0 0 0-1.614-.913L.296 19.275a2.182 2.182 0 0 0 .812 2.999 2.24 2.24 0 0 0 1.086.288h6.983a9.322 9.322 0 0 0-3.845-8.237l1.666-2.892a11.792 11.792 0 0 1 4.87 11.129h5.896a21.43 21.43 0 0 0-8.837-18.7l2.04-3.53a.365.365 0 0 1 .634 0l9.12 15.784a.365.365 0 0 1-.314.547h-2.37c.045.742.045 1.484 0 2.226h2.37a2.62 2.62 0 0 0 2.26-3.932z" />
    </svg>
  )
}

const META_BUTTON = `${BAR_BUTTON} h-[30px] w-auto! min-w-0 gap-1.5 px-2 text-sm font-normal`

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

function TasksMenu({ tasks }: { tasks: readonly ProgressTask[] }) {
  const done = tasks.filter((t) => t.status === 'completed').length
  const summary = `${done} of ${tasks.length} to-dos done`
  return (
    <DropdownMenu>
      <Tip label="To-dos">
        <DropdownMenuTrigger render={<Button variant="ghost" size="sm" className={`${META_BUTTON} tabular-nums`} aria-label={summary} />}>
          <ListChecksIcon />
          <span>
            {done}/{tasks.length}
          </span>
        </DropdownMenuTrigger>
      </Tip>
      <DropdownMenuContent align="end" className="max-w-96">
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
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
