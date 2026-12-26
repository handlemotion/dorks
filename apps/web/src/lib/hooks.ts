import type { Block, NoticeHook } from '@dorks/shared'
import {
  MessageSquareIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleXIcon,
  ClockIcon,
  EyeIcon,
  EyeOffIcon,
  GitBranchIcon,
  GitMergeIcon,
  GitPullRequestIcon,
  MessageCircleIcon,
  MessageSquareDiffIcon,
  RocketIcon,
  TriangleAlertIcon,
  type AppIcon,
} from '@dorks/ui/icons'

// Autonomy events (docs/autonomy.md) as the thread and Progress show them: one plain line saying what happened ("Got a comment from
// octocat on #12"), with an icon for its kind. The agent receives the full digest; people read this.

export type HookLine = { title: string; icon: AppIcon }

type Item = { kind: string; summary: string }
type Section = { number: string; items: Item[] }

/** The digest's sections (`## owner/name#12: title`) and their items (`- kind: summary`), as `renderNotification` writes them. */
function sections(text: string): Section[] {
  const out: Section[] = []
  for (const line of text.split('\n')) {
    const head = /^## [^#\s]+#(\d+)/.exec(line)
    if (head) out.push({ number: head[1], items: [] })
    const item = /^- ([a-z_]+)(?: \([^)]*\))?: (.*)$/.exec(line)
    if (item && out.length) out[out.length - 1].items.push({ kind: item[1], summary: item[2] })
  }
  return out
}

const names = (xs: string[]) => (xs.length <= 2 ? xs.join(' and ') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`)
const loginOf = (summary: string) => summary.split(' ')[0].replace(/^@/, '')
const unique = (xs: string[]) => [...new Set(xs)]

/** What happened on one PR, most telling first. */
function phrases({ number, items }: Section): string[] {
  const pr = `#${number}`
  const of = (kind: string) => items.filter((i) => i.kind === kind)
  const out: string[] = []
  if (of('closed').length) out.push(`${pr} was ${/\bmerged\b/i.test(of('closed')[0].summary) ? 'merged' : 'closed'}`)
  if (of('ci_failed').length) out.push(`CI failed on ${pr}`)
  if (of('conflict').length) out.push(`${pr} has merge conflicts`)
  if (of('base_changed').length) out.push(`${pr}'s base branch changed`)
  for (const r of of('review')) {
    const login = loginOf(r.summary)
    // The server writes GitHub's review state: "@octocat reviewed PR #12: changes_requested (url)."
    out.push(
      / approved\b/.test(r.summary)
        ? `${login} approved ${pr}`
        : / (requested changes|changes_requested)\b/.test(r.summary)
          ? `${login} requested changes on ${pr}`
          : `Got a review from ${login} on ${pr}`,
    )
  }
  const comments = of('comment')
  if (comments.length) out.push(`Got ${comments.length === 1 ? 'a comment' : `${comments.length} comments`} from ${names(unique(comments.map((c) => loginOf(c.summary))))} on ${pr}`)
  if (of('pushed_after_merge').length) out.push(`Commits were pushed to ${pr} after it merged`)
  if (of('ship_failed').length) out.push(`${pr} failed to ship`)
  if (of('deployed').length) out.push(`${pr} is live; checking it there`)
  if (of('ready').length) out.push(`${pr} is green and approved`)
  else if (of('ci_passed').length) out.push(`CI passed on ${pr}`)
  return out
}

/** The icon of the most telling kind in a digest. */
const NOTIFY_ICONS: [string, AppIcon][] = [
  ['ship_failed', CircleXIcon],
  ['ci_failed', CircleXIcon],
  ['pushed_after_merge', TriangleAlertIcon],
  ['conflict', TriangleAlertIcon],
  ['closed', GitMergeIcon],
  ['review', MessageSquareDiffIcon],
  ['comment', MessageCircleIcon],
  ['base_changed', GitBranchIcon],
  ['deployed', RocketIcon],
  ['ready', CircleCheckIcon],
  ['ci_passed', CircleCheckIcon],
]

function mergeNotifyLine(hook: Extract<NoticeHook, { type: 'notify' }>): HookLine {
  const pr = hook.prs[0] ? `#${hook.prs[0].number}` : 'pull request'
  if (/chose not to merge/i.test(hook.text)) return { title: `Declined merge for ${pr}`, icon: CircleXIcon }
  const failed = /but it did not merge:\s*(.*?)(?:\s*Fix what that names|$)/is.exec(hook.text)
  if (failed) return { title: `Merge failed for ${pr}${failed[1] ? `: ${failed[1]}` : ''}`, icon: CircleXIcon }
  if (/handed to GitHub to merge/i.test(hook.text)) return { title: `Queued ${pr} to merge`, icon: GitMergeIcon }
  if (/is merged/i.test(hook.text)) return { title: `Merged ${pr}`, icon: GitMergeIcon }
  return { title: `Merge update on ${pr}`, icon: GitMergeIcon }
}

function approvalNotifyLine(hook: Extract<NoticeHook, { type: 'notify' }>): HookLine {
  const denied = /^The user denied your request:\s*(.+?)(?:\.\s|\.?$)/im.exec(hook.text)
  if (denied) return { title: `Denied: ${denied[1]!.trim()}`, icon: CircleXIcon }
  const failed = /^The user allowed "(.+?)",\s*but it failed:?\s*(.*?)(?:\s*Fix what that names|$)/is.exec(hook.text)
  if (failed) return { title: `Setup change failed: ${failed[1]!.trim()}${failed[2] ? ` (${failed[2]})` : ''}`, icon: CircleXIcon }
  const allowed = /^The user allowed:\s*(.+?)(?:\.\s|\.?$)/im.exec(hook.text)
  if (allowed) return { title: `Allowed: ${allowed[1]!.trim()}`, icon: CircleCheckIcon }
  const first = hook.text.split('\n')[0]?.trim() ?? 'Approval update'
  return { title: first.length > 80 ? `${first.slice(0, 80)}…` : first, icon: CircleCheckIcon }
}

function notifyLine(hook: Extract<NoticeHook, { type: 'notify' }>): HookLine {
  if (hook.source === 'preview') {
    // The owner's own comments on the preview: the digest is their words, one comment per paragraph.
    const comments = hook.text.split('\n\n').filter((t) => t.trim())
    const first = comments[0]?.split('\n')[0] ?? ''
    const title = comments.length > 1 ? `${comments.length} comments on the preview` : `Comment on the preview: “${first.length > 80 ? `${first.slice(0, 80)}…` : first}”`
    return { title, icon: MessageSquareIcon }
  }
  if (hook.source === 'merge') return mergeNotifyLine(hook)
  if (hook.source === 'approval') return approvalNotifyLine(hook)
  const said = sections(hook.text).flatMap(phrases)
  const prs = hook.prs.map((p) => `#${p.number}`)
  const title = said.length ? said.join('; ') : `Update on ${names(prs) || 'your pull request'}`
  const icon = NOTIFY_ICONS.find(([kind]) => hook.kinds.includes(kind as never))?.[1] ?? GitPullRequestIcon
  return { title, icon }
}

/** Label and icon for any automated wake-up notice shown as a turn boundary in the thread. */
export function wakeLine(block: Extract<Block, { kind: 'notice' }>): HookLine {
  if (block.hook) return hookLine(block.hook)
  const job = /^Woken by the job "([^"]+)"(?::\s*(.*))?$/.exec(block.text)
  if (job) return { title: job[2] ? `${job[1]} · ${job[2]}` : job[1]!, icon: ClockIcon }
  return { title: block.text, icon: ClockIcon }
}

function subscriptionLine(hook: Extract<NoticeHook, { type: 'subscription' }>): HookLine {
  const pr = `#${hook.number}`
  if (hook.status === 'stalled') return { title: `Stopped fixing CI on ${pr}${hook.reason ? `: ${hook.reason}` : ''}`, icon: CircleAlertIcon }
  if (hook.status === 'ended') return { title: `Stopped watching ${pr}${hook.reason ? ` (${hook.reason})` : ''}`, icon: EyeOffIcon }
  if (hook.reason === 'CI passed') return { title: `CI passed on ${pr}; fixing again if it fails`, icon: CircleCheckIcon }
  return { title: `${hook.reason === 'resumed' ? 'Watching again' : 'Watching'} ${pr} for CI, reviews and comments`, icon: EyeIcon }
}

export function hookLine(hook: NoticeHook): HookLine {
  switch (hook.type) {
    case 'notify':
      return notifyLine(hook)
    case 'pr_opened':
      return { title: `Opened PR #${hook.number}`, icon: GitPullRequestIcon }
    case 'pr_merged':
      return { title: `PR #${hook.number} merged`, icon: GitMergeIcon }
    case 'subscription':
      return subscriptionLine(hook)
  }
}
