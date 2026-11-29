import { useEffect, useRef, useState, useSyncExternalStore, type ComponentType } from 'react'
import { useLocation, useNavigate } from '@tanstack/react-router'
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  BugIcon,
  CircleXIcon,
  CopyIcon,
  FolderGit2Icon,
  GitBranchIcon,
  GitPullRequestIcon,
  HashIcon,
  LinkIcon,
  MailOpenIcon,
  MoonIcon,
  PencilLineIcon,
  SearchIcon,
  SquareArrowOutUpRightIcon,
  SunIcon,
  Trash2Icon,
  UserPlusIcon,
} from 'lucide-react'
import { toast } from 'sonner'
import type { Dork } from '@dorks/client'
import { useDorksClient } from '@dorks/client/react'
import { Button } from '@dorks/ui/button'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@dorks/ui/dialog'
import { DropdownMenuGroup, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger } from '@dorks/ui/dropdown-menu'
import { Input } from '@dorks/ui/input'
import { useArchiveDork } from '../lib/archive'
import { copyFetched, copyText } from '../lib/contextMenu'
import { openExternal } from '../lib/desktop'
import { useChatPeople } from '../lib/share'
import { showPeopleMenu } from './ChatPeople'

/**
 * A chat's actions, one list for its sidebar row's right-click menu and the ••• in its header, with an icon on every row:
 * Rename, Add people (a team org, the row only: the header has the people beside it), Mark as read (when unread), then Stop, Go to sleep
 * or Wake up by the session's state;
 * Open in (its pull requests, the repository and the branch on GitHub) and Copy (link, branch, pull request link, session ID, debug ID) as submenus;
 * Archive (Stop and archive while it works) or Restore, and Delete. Only what the chat has shows: no PR rows without a PR, no Stop when
 * it is still.
 *
 * With a `query` (the header menu's search field) the submenus open up into one flat list of the rows whose full name matches.
 * Rename and Delete open their dialog from `ChatDialogsHost`, so it outlives the menu that asked for it.
 */
export function ChatActionItems({ dork, link, query = '', at, onRun }: { dork: Dork; link: () => string; query?: string; at?: { x: number; y: number }; onRun?: () => void }) {
  const groups = useChatActions(dork, link, at)
  const q = query.trim().toLowerCase()
  if (q) {
    const hits = groups
      .flat()
      .flatMap((e) => ('items' in e ? e.items : [e]))
      .filter((a) => (a.search ?? a.label).toLowerCase().includes(q))
    if (!hits.length) return <p className="flex h-[30px] items-center px-2 text-sm text-muted-foreground">No matching actions</p>
    return hits.map((a) => <ActionRow key={a.search ?? a.label} action={a} label={a.search ?? a.label} onRun={onRun} />)
  }
  return groups.map((group, i) => (
    <DropdownMenuGroup key={i}>
      {i > 0 && <DropdownMenuSeparator />}
      {group.map((e) =>
        'items' in e ? (
          <DropdownMenuSub key={e.label}>
            <DropdownMenuSubTrigger>
              <e.icon />
              {e.label}
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="min-w-48">
              {e.items.map((a) => (
                <ActionRow key={a.label} action={a} label={a.label} onRun={onRun} />
              ))}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        ) : (
          <ActionRow key={e.label} action={e} label={e.label} onRun={onRun} />
        ),
      )}
    </DropdownMenuGroup>
  ))
}

/** The search field at the top of a menu of chat actions: typing stays in it, ↓ moves into the rows, Enter runs the first match. */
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

type Action = { label: string; search?: string; icon: ComponentType; run: () => void; destructive?: boolean }
type Submenu = { label: string; icon: ComponentType; items: Action[] }
type Entry = Action | Submenu

function ActionRow({ action, label, onRun }: { action: Action; label: string; onRun?: () => void }) {
  return (
    <DropdownMenuItem
      variant={action.destructive ? 'destructive' : undefined}
      onClick={() => {
        onRun?.()
        action.run()
      }}
    >
      <action.icon />
      {label}
    </DropdownMenuItem>
  )
}

const github = (repo: string, path = '') => `https://github.com/${repo}${path}`
const fail = (what: string) => (e: unknown) => toast.error(e instanceof Error ? e.message : `Could not ${what}`)

function useChatActions(dork: Dork, link: () => string, at?: { x: number; y: number }): Entry[][] {
  const { actions } = useDorksClient()
  const archive = useArchiveDork()
  const people = useChatPeople()
  const prs = (dork.prs?.length ? dork.prs : dork.prUrl ? [{ url: dork.prUrl, number: Number(/\/pull\/(\d+)/.exec(dork.prUrl)?.[1]) }] : []).filter((p) => p.url)
  const lead = prs.at(-1)
  const branch = dork.repo && dork.branch ? dork.branch : undefined

  const edit: Action[] = [
    { label: 'Rename', icon: PencilLineIcon, run: () => askChat('rename', dork) },
    ...(people && at ? [{ label: 'Add people…', icon: UserPlusIcon, run: () => showPeopleMenu(at, dork) }] : []),
    ...(dork.unread ? [{ label: 'Mark as read', icon: MailOpenIcon, run: () => void actions.markRead(dork.id).catch(fail('mark it read')) }] : []),
    ...lifecycle(dork, actions),
  ]
  const openIn: Action[] = [
    ...prs.map((p) => ({
      label: `Pull request${prs.length > 1 && p.number ? ` #${p.number}` : ''}`,
      search: `Open pull request${p.number ? ` #${p.number}` : ''}`,
      icon: GitPullRequestIcon,
      run: () => openExternal(p.url!),
    })),
    ...(dork.repo ? [{ label: 'Repository on GitHub', search: 'Open repository on GitHub', icon: FolderGit2Icon, run: () => openExternal(github(dork.repo)) }] : []),
    ...(branch ? [{ label: 'Branch on GitHub', search: 'Open branch on GitHub', icon: GitBranchIcon, run: () => openExternal(github(dork.repo, `/tree/${branch}`)) }] : []),
  ]
  const copy: Action[] = [
    { label: 'Link', search: 'Copy link', icon: LinkIcon, run: () => copyText(link(), 'Link copied') },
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
  ]
  const leave: Action[] = [
    dork.archived
      ? { label: 'Restore', search: 'Restore from archive', icon: ArchiveRestoreIcon, run: () => void archive(dork.id, false).catch(fail('restore the chat')) }
      : // Archiving a working chat stops its turn too (the lifecycle machine's archive), so it says so.
        { label: dork.state === 'working' ? 'Stop and archive' : 'Archive', icon: ArchiveIcon, run: () => void archive(dork.id).catch(fail('archive the chat')) },
    { label: 'Delete', search: 'Delete chat', icon: Trash2Icon, destructive: true, run: () => askChat('delete', dork) },
  ]
  return [edit, [...(openIn.length ? [{ label: 'Open in', icon: SquareArrowOutUpRightIcon, items: openIn }] : []), { label: 'Copy', icon: CopyIcon, items: copy }], leave]
}

/**
 * What the session's computer can do next, from its state: Stop a turn while it works, Go to sleep while it waits (the sleep timer, now),
 * Wake up while it sleeps or after a failure (no message: it comes up and waits). Nothing while it is on its way up or archived.
 */
function lifecycle(dork: Dork, actions: ReturnType<typeof useDorksClient>['actions']): Action[] {
  if (dork.archived) return []
  switch (dork.state) {
    case 'working':
      return [{ label: 'Stop', search: 'Stop the agent', icon: CircleXIcon, destructive: true, run: () => void actions.interrupt(dork.id).catch(fail('stop the agent')) }]
    case 'idle':
      // A local session never sleeps (docs/local-dorks.md).
      if (dork.location === 'local') return []
      return [{ label: 'Go to sleep', icon: MoonIcon, run: () => void actions.sleep(dork.id).catch(fail('put it to sleep')) }]
    case 'sleeping':
    case 'error':
      return [{ label: 'Wake up', icon: SunIcon, run: () => void actions.wake(dork.id).catch(fail('wake it')) }]
    default:
      return []
  }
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
