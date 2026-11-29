import { useEffect, useRef, useState, useSyncExternalStore, type ComponentType, type ReactNode } from 'react'
import { useLocation, useNavigate } from '@tanstack/react-router'
import {
  ArchiveRestoreIcon,
  BugIcon,
  ChartLineIcon,
  CheckIcon,
  CircleXIcon,
  CopyIcon,
  FlagIcon,
  FolderGit2Icon,
  GitBranchIcon,
  GitPullRequestIcon,
  HashIcon,
  InfoIcon,
  LinkIcon,
  MailIcon,
  MailOpenIcon,
  MessageSquareHeartIcon,
  MoreHorizontalIcon,
  PencilLineIcon,
  PlusIcon,
  SearchIcon,
  SquareTerminalIcon,
  SunIcon,
  Trash2Icon,
  UserPlusIcon,
} from 'lucide-react'
import { toast } from 'sonner'
import type { Dork } from '@dorks/client'
import { versionedName } from '@dorks/shared'
import { useDorksClient } from '@dorks/client/react'
import { Button } from '@dorks/ui/button'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@dorks/ui/dialog'
import { DropdownMenuGroup, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger } from '@dorks/ui/dropdown-menu'
import { Input } from '@dorks/ui/input'
import { useArchiveDork } from '../lib/archive'
import { REPO_URL } from '../lib/changelog'
import { copyFetched, copyText } from '../lib/contextMenu'
import { openExternal } from '../lib/desktop'
import { useChatPeople } from '../lib/share'
import { ago } from '../lib/time'
import { showPeopleMenu } from './ChatPeople'
import { SEND_KEY } from './Reply'
import { AGENT_NAMES } from './SessionChat'
import { Tip } from './Tip'

/*
 * A chat's menus, laid out after the reference the owner gave (Devin's session menus), with only actions Dorks really has:
 *
 * The header's •••  (ChatHeaderMenuItems): Search; Rename ⌥⌘R, New session in <repo>, Mark done ⇧⌘E (archive), Stop session (the
 * agent stops and the computer sleeps; Wake up once it sleeps); Open in ›, Copy ›, More ›; Give feedback, Report session; Session
 * details and what the session is (agent, where, status, started, messages).
 *
 * A sidebar row's right click and its hover ••• (ChatRowMenuItems): Rename, New session in <repo>, Copy session link, Mark unread
 * (or read), Mark done, Stop session; More › (Open in and Copy's rows, Add people, Delete).
 *
 * Mark done and Stop session carry an ⓘ that says what they do. Rename and Delete open their dialog from `ChatDialogsHost`, so it
 * outlives the menu that asked for it. With a `query` (the header's search) every row, submenus' too, is one flat filtered list.
 */

type Action = { label: string; search?: string; icon: ComponentType; run: () => void; destructive?: boolean; shortcut?: string; info?: string }
type Sub = { label: string; icon: ComponentType; items: (Action | 'separator')[] }
type Entry = Action | Sub
type Point = { x: number; y: number }

const MAC = SEND_KEY === '⌘'
/** The open chat's shortcuts (`useChatShortcuts`), as the menus print them. */
const RENAME_KEY = MAC ? '⌥⌘R' : 'Ctrl+Alt+R'
const DONE_KEY = MAC ? '⇧⌘E' : 'Ctrl+Shift+E'

const github = (repo: string, path = '') => `https://github.com/${repo}${path}`
const fail = (what: string) => (e: unknown) => toast.error(e instanceof Error ? e.message : `Could not ${what}`)
const nameOf = (repo: string) => repo.slice(repo.indexOf('/') + 1)

/** Every action a chat has right now, by name; one that does not apply (no PR, no repo, the wrong state) is undefined. */
function useChatActionSet(dork: Dork, link: () => string, at?: Point) {
  const { actions } = useDorksClient()
  const archive = useArchiveDork()
  const people = useChatPeople()
  const navigate = useNavigate()
  const prs = (dork.prs?.length ? dork.prs : dork.prUrl ? [{ url: dork.prUrl, number: Number(/\/pull\/(\d+)/.exec(dork.prUrl)?.[1]) || undefined }] : []).filter((p) => p.url)
  const lead = prs.at(-1)
  const branch = dork.repo && dork.branch ? dork.branch : undefined
  const some = <T,>(cond: unknown, v: T) => (cond ? v : undefined)

  return {
    rename: { label: 'Rename', icon: PencilLineIcon, shortcut: RENAME_KEY, run: () => askChat('rename', dork) } as Action,
    newSession: some(dork.repo, {
      label: `New session in ${nameOf(dork.repo)}`,
      icon: PlusIcon,
      run: () => void navigate({ to: '/dorks', search: { repo: dork.repo, location: dork.location } }),
    } as Action),
    markDone: (dork.archived
      ? { label: 'Restore', search: 'Restore from archive', icon: ArchiveRestoreIcon, run: () => void archive(dork.id, false).catch(fail('restore the chat')) }
      : {
          label: 'Mark done',
          icon: CheckIcon,
          shortcut: DONE_KEY,
          info: 'Archives the chat and puts its computer to sleep. Restore it from Archived.',
          run: () => void archive(dork.id).catch(fail('mark it done')),
        }) as Action,
    lifecycle: lifecycleAction(dork, actions),
    openIn: openInActions(dork, prs, branch),
    copyLink: { label: 'Copy session link', icon: CopyIcon, run: () => copyText(link(), 'Link copied') } as Action,
    copy: [
      { label: 'Session link', search: 'Copy session link', icon: LinkIcon, run: () => copyText(link(), 'Link copied') },
      ...(branch ? [{ label: 'Branch name', search: 'Copy branch name', icon: GitBranchIcon, run: () => copyText(branch, 'Branch name copied') }] : []),
      ...(lead ? [{ label: 'Pull request link', search: 'Copy pull request link', icon: GitPullRequestIcon, run: () => copyText(lead.url!, 'Pull request link copied') }] : []),
      { label: 'Session ID', search: 'Copy session ID', icon: HashIcon, run: () => copyText(dork.id, 'Session ID copied') },
      // docs/debugging.md: unlike the session ID, a debug ID lets another chat's agent read this one, read-only, for 24 hours.
      {
        label: 'Debug ID',
        search: 'Copy debug ID',
        icon: BugIcon,
        run: () =>
          void copyFetched(actions.debugId(dork.id).then((r) => r.debugId)).then(
            () => toast('Debug ID copied', { description: 'Paste it into another chat to let its agent debug this one, read-only, for 24 hours.' }),
            fail('copy a debug ID'),
          ),
      },
    ] as Action[],
    markRead: dork.unread
      ? ({ label: 'Mark as read', icon: MailOpenIcon, run: () => void actions.markRead(dork.id).catch(fail('mark it read')) } as Action)
      : ({ label: 'Mark unread', icon: MailIcon, run: () => void actions.markUnread(dork.id).catch(fail('mark it unread')) } as Action),
    addPeople: some(people && at, { label: 'Add people…', icon: UserPlusIcon, run: () => showPeopleMenu(at!, dork) } as Action),
    delete: { label: 'Delete', search: 'Delete session', icon: Trash2Icon, destructive: true, run: () => askChat('delete', dork) } as Action,
    feedback: { label: 'Give feedback', icon: MessageSquareHeartIcon, run: () => openExternal(`${REPO_URL}/issues/new?title=${encodeURIComponent('Feedback: ')}`) } as Action,
    report: { label: 'Report session', icon: FlagIcon, run: () => openExternal(reportUrl(dork)) } as Action,
  }
}

type Actions = ReturnType<typeof useDorksClient>['actions']

/** Stop session while the computer is up (a local one never sleeps: its Stop only stops the turn), Wake up once it sleeps or failed. */
function lifecycleAction(dork: Dork, actions: Actions): Action | undefined {
  if (dork.archived) return undefined
  const local = dork.location === 'local'
  if (dork.state === 'working' || (dork.state === 'idle' && !local))
    return {
      label: 'Stop session',
      icon: CircleXIcon,
      destructive: true,
      info: local ? 'Stops the agent. Your next message starts it again.' : 'Stops the agent and puts its computer to sleep. Your next message wakes it.',
      run: () => void (local ? actions.interrupt(dork.id) : actions.sleep(dork.id)).catch(fail('stop the session')),
    }
  if (dork.state === 'sleeping' || dork.state === 'error')
    return { label: 'Wake up', icon: SunIcon, info: 'Starts its computer without a message. It sleeps again when idle.', run: () => void actions.wake(dork.id).catch(fail('wake it')) }
  return undefined
}

/** Open in: each pull request, the repository and the branch on GitHub. */
function openInActions(dork: Dork, prs: { url?: string; number?: number }[], branch: string | undefined): Action[] {
  return [
    ...prs.map((p): Action => ({
      label: `Pull request${prs.length > 1 && p.number ? ` #${p.number}` : ''}`,
      search: `Open pull request${p.number ? ` #${p.number}` : ''}`,
      icon: GitPullRequestIcon,
      run: () => openExternal(p.url!),
    })),
    ...(dork.repo ? [{ label: 'Repository on GitHub', search: 'Open repository on GitHub', icon: FolderGit2Icon, run: () => openExternal(github(dork.repo)) }] : []),
    ...(branch ? [{ label: 'Branch on GitHub', search: 'Open branch on GitHub', icon: GitBranchIcon, run: () => openExternal(github(dork.repo, `/tree/${branch}`)) }] : []),
  ]
}

/** A GitHub issue about this session, with what helps to look into it and nothing private (no repository, no messages). */
function reportUrl(dork: Dork) {
  const body = [
    'What went wrong:',
    '',
    '',
    '---',
    `Session: ${dork.id}`,
    `Agent: ${AGENT_NAMES[dork.provider]}${dork.agentModel || dork.model ? ` (${dork.agentModel ?? dork.model})` : ''}`,
    `Status: ${dork.state}`,
    `Where: ${dork.location ?? 'cloud'}`,
  ].join('\n')
  return `${REPO_URL}/issues/new?title=${encodeURIComponent('Session report: ')}&body=${encodeURIComponent(body)}`
}

const present = <T,>(xs: (T | undefined | false)[]) => xs.filter(Boolean) as T[]

/** The header's ••• (after the reference's session menu): Search, then the chat's actions, then what the session is. */
export function ChatHeaderMenuItems({ dork, query, messages, onShowDetails }: { dork: Dork; query: string; messages?: number; onShowDetails?: () => void }) {
  const a = useChatActionSet(dork, () => window.location.href)
  const groups: Entry[][] = [
    present([a.rename, a.newSession, a.markDone, a.lifecycle]),
    present<Entry>([
      a.openIn.length > 0 && { label: 'Open in', icon: SquareTerminalIcon, items: a.openIn },
      { label: 'Copy', icon: CopyIcon, items: a.copy },
      { label: 'More', icon: MoreHorizontalIcon, items: present<Action | 'separator'>([dork.unread && a.markRead, a.addPeople, 'separator', a.delete]) },
    ]),
    [a.feedback, a.report],
  ]
  if (query.trim()) return <Filtered groups={groups} query={query} />
  return (
    <>
      <Groups groups={groups} />
      <DropdownMenuSeparator />
      {onShowDetails && <ActionRow action={{ label: 'Session details', icon: ChartLineIcon, run: onShowDetails }} />}
      <Insights dork={dork} messages={messages} />
    </>
  )
}

/** A sidebar row's menu (its right click and its hover •••), after the reference's sidebar menu. */
export function ChatRowMenuItems({ dork, link, at, active }: { dork: Dork; link: () => string; at?: Point; active?: boolean }) {
  const a = useChatActionSet(dork, link, at)
  const more = present<Action | 'separator'>([...a.openIn, 'separator', ...a.copy.slice(1), 'separator', a.addPeople, a.delete])
  return (
    <Groups
      // The sidebar's menu, as the reference's, prints no shortcuts: they work in the open chat.
      noShortcut
      groups={[
        // The open chat is read the moment it shows, so it offers no Mark unread.
        present([a.rename, a.newSession, a.copyLink, (dork.unread || !active) && a.markRead, a.markDone, a.lifecycle]),
        [{ label: 'More', icon: MoreHorizontalIcon, items: more }],
      ]}
    />
  )
}

/** What the session is, under the header's menu: label and value per line, as the reference's Session insights. */
function Insights({ dork, messages }: { dork: Dork; messages?: number }) {
  const model = versionedName(dork.agentModel) ?? versionedName(dork.model) ?? dork.agentModel ?? dork.model
  const rows: [string, ReactNode][] = [
    ['Agent', `${AGENT_NAMES[dork.provider]}${model ? ` · ${model}` : ''}`],
    ['Where', dork.location === 'local' ? 'This computer' : 'Cloud sandbox'],
    ['Status', STATUS[dork.state]],
    ['Started', ago(dork.createdAt)],
    ...(messages !== undefined ? [['Your messages', String(messages)] as [string, ReactNode]] : []),
    ...(dork.prs?.length ? [['Pull requests', String(dork.prs.length)] as [string, ReactNode]] : []),
  ]
  return (
    <dl className="flex flex-col gap-0.5 px-2 pt-1 pb-1.5 text-sm leading-5">
      {rows.map(([label, value]) => (
        <div key={label} className="flex min-w-0 gap-1">
          <dt className="shrink-0 text-muted-foreground">{label}:</dt>
          <dd className="min-w-0 truncate">{value}</dd>
        </div>
      ))}
    </dl>
  )
}

const STATUS: Record<Dork['state'], string> = { creating: 'Starting', working: 'Working', idle: 'Waiting for you', sleeping: 'Asleep', waking: 'Waking up', error: 'Stopped by an error' }

function Groups({ groups, noShortcut }: { groups: Entry[][]; noShortcut?: boolean }) {
  return groups
    .filter((g) => g.length)
    .map((group, i) => (
      <DropdownMenuGroup key={i}>
        {i > 0 && <DropdownMenuSeparator />}
        {group.map((e) => ('items' in e ? <SubRow key={e.label} sub={e} /> : <ActionRow key={e.label} action={e} noShortcut={noShortcut} />))}
      </DropdownMenuGroup>
    ))
}

function SubRow({ sub }: { sub: Sub }) {
  const items = sub.items.filter((x, i, all) => x !== 'separator' || (i > 0 && all[i - 1] !== 'separator' && i < all.length - 1))
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger className={ICON_MUTED}>
        <sub.icon />
        {sub.label}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="min-w-52">{items.map((x, i) => (x === 'separator' ? <DropdownMenuSeparator key={i} /> : <ActionRow key={x.label} action={x} />))}</DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}

/** The search's results: every row whose full name matches, submenus' too, in one list. */
function Filtered({ groups, query }: { groups: Entry[][]; query: string }) {
  const q = query.trim().toLowerCase()
  const hits = groups
    .flat()
    .flatMap((e) => ('items' in e ? e.items.filter((x): x is Action => x !== 'separator') : [e]))
    .filter((x) => (x.search ?? x.label).toLowerCase().includes(q))
  if (!hits.length) return <p className="flex h-[30px] items-center px-2 text-sm text-muted-foreground">No matching actions</p>
  return hits.map((x) => <ActionRow key={x.search ?? x.label} action={{ ...x, label: x.search ?? x.label }} />)
}

/** The reference's icons are grey beside black labels; a destructive row's stay red (the item's own `*:[svg]` rule). */
const ICON_MUTED = '[&_svg]:text-muted-foreground'

function ActionRow({ action, noShortcut }: { action: Action; noShortcut?: boolean }) {
  return (
    <DropdownMenuItem variant={action.destructive ? 'destructive' : undefined} className={ICON_MUTED} onClick={action.run}>
      <action.icon />
      {action.label}
      {action.shortcut && !noShortcut && <DropdownMenuShortcut>{action.shortcut}</DropdownMenuShortcut>}
      {action.info && (
        <Tip label={action.info} side="right">
          <span aria-label={action.info} className={`${action.shortcut && !noShortcut ? 'ml-2' : 'ml-auto'} flex`}>
            <InfoIcon aria-hidden />
          </span>
        </Tip>
      )}
    </DropdownMenuItem>
  )
}

/** The search field at the top of the header's menu: typing stays in it, ↓ moves into the rows, Enter runs the first match. */
export function ChatActionSearch({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const input = useRef<HTMLInputElement>(null)
  // The menu focuses itself as it opens; the field takes the focus right after.
  useEffect(() => void requestAnimationFrame(() => input.current?.focus()), [])
  return (
    <>
      <label className="flex h-[30px] shrink-0 items-center gap-2 px-2 text-sm text-muted-foreground">
        <SearchIcon aria-hidden className="size-3.5 shrink-0" />
        <input
          ref={input}
          value={value}
          placeholder="Search"
          aria-label="Search chat actions"
          className="min-w-0 flex-1 bg-transparent text-foreground outline-none placeholder:text-muted-foreground"
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              input.current?.closest('[role=menu]')?.querySelector<HTMLElement>('[role=menuitem]')?.click()
            }
            // The menu's own keys (arrows into the rows, Escape to close) pass; letters and Space stay in the field.
            if (!['ArrowDown', 'ArrowUp', 'Escape', 'Tab'].includes(e.key)) e.stopPropagation()
          }}
        />
      </label>
      <DropdownMenuSeparator />
    </>
  )
}

/** The open chat's shortcuts the menus print: Rename (⌥⌘R) and Mark done (⇧⌘E). */
export function useChatShortcuts(dork: Dork | null | undefined) {
  const archive = useArchiveDork()
  useEffect(() => {
    if (!dork) return
    const onKey = (e: KeyboardEvent) => {
      if (!(MAC ? e.metaKey : e.ctrlKey)) return
      // `code`, not `key`: with Option held a Mac types ® for R.
      if (e.code === 'KeyR' && e.altKey && !e.shiftKey) {
        e.preventDefault()
        askChat('rename', dork)
      } else if (e.code === 'KeyE' && e.shiftKey && !e.altKey && !dork.archived) {
        e.preventDefault()
        void archive(dork.id).catch(fail('mark it done'))
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [dork, archive])
}

// ---- Rename and Delete: their dialogs, mounted once (ChatDialogsHost), so a menu that closes does not take them with it ----

type Ask = { kind: 'rename' | 'delete'; id: string; title: string; key: number } | undefined
let ask: Ask
const listeners = new Set<() => void>()
const setAsk = (next: Ask) => {
  ask = next
  for (const l of listeners) l()
}
const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => void listeners.delete(l)
}

/** Asks for a chat's new name, or to confirm deleting it, after the menu has closed. */
const askChat = (kind: 'rename' | 'delete', dork: Dork) => setTimeout(() => setAsk({ kind, id: dork.id, title: dork.title, key: Date.now() }), 0)

/** Where Rename and Delete ask: mount once inside the app's client. Deleting the open chat leaves for a new session. */
export function ChatDialogsHost() {
  const current = useSyncExternalStore(subscribe, () => ask)
  const close = () => setAsk(undefined)
  if (current?.kind === 'rename') return <RenameDialog key={current.key} id={current.id} title={current.title} onClose={close} />
  if (current?.kind === 'delete') return <DeleteDialog key={current.key} id={current.id} onClose={close} />
  return null
}

function RenameDialog({ id, title, onClose }: { id: string; title: string; onClose: () => void }) {
  const { actions } = useDorksClient()
  const [name, setName] = useState(title)
  const save = () => {
    const next = name.trim()
    onClose()
    if (next && next !== title) void actions.renameDork(id, next).catch(fail('rename the chat'))
  }
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <form
          className="contents"
          onSubmit={(e) => {
            e.preventDefault()
            save()
          }}
        >
          <DialogHeader className="gap-2">
            <DialogTitle className="text-sm font-medium">Rename chat</DialogTitle>
          </DialogHeader>
          <Input autoFocus aria-label="Chat name" value={name} maxLength={200} onFocus={(e) => e.target.select()} onChange={(e) => setName(e.target.value)} />
          <DialogFooter>
            <DialogClose render={<Button variant="outline" size="sm" />}>Cancel</DialogClose>
            <Button type="submit" size="sm" disabled={!name.trim()}>
              Rename
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function DeleteDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const { actions } = useDorksClient()
  const navigate = useNavigate()
  const { search } = useLocation()
  const [deleting, setDeleting] = useState(false)
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader className="gap-2">
          <DialogTitle className="text-sm font-medium">Delete this chat?</DialogTitle>
          <DialogDescription className="text-sm leading-5">Its transcript and sandbox go away. The pull request stays on GitHub.</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" size="sm" />}>Cancel</DialogClose>
          <Button
            variant="destructive"
            size="sm"
            disabled={deleting}
            onClick={async () => {
              setDeleting(true)
              try {
                // Gone from the sidebar at once (optimistic); the page leaves without waiting for the box to be destroyed.
                const done = actions.deleteDork(id)
                if ((search as { dork?: unknown }).dork === id) await navigate({ to: '/dorks', search: {} })
                await done
                onClose()
              } catch (e) {
                fail('delete the chat')(e)
                setDeleting(false)
              }
            }}
          >
            {deleting ? 'Deleting…' : 'Delete'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
