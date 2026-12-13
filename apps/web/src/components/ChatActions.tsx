import { MountedDialog } from './MountedDialog'
import { useEffect, useState, useSyncExternalStore, type ComponentType } from 'react'
import { useLocation, useNavigate } from '@tanstack/react-router'
import {
  ArchiveRestoreIcon,
  BugIcon,
  CheckIcon,
  CircleXIcon,
  CopyIcon,
  GitBranchIcon,
  GitPullRequestIcon,
  LinkIcon,
  MailOpenIcon,
  MessageSquareWarningIcon,
  PencilLineIcon,
  Trash2Icon,
  UserPlusIcon,
} from 'lucide-react'
import { toast } from 'sonner'
import type { Dork } from '@dorks/client'
import { useDork, useDorks, useDorksClient } from '@dorks/client/react'
import { Button } from '@dorks/ui/button'
import { Checkbox } from '@dorks/ui/checkbox'
import { DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@dorks/ui/dialog'
import { DropdownMenuItem, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger } from '@dorks/ui/dropdown-menu'
import { Field, FieldLabel } from '@dorks/ui/field'
import { Input } from '@dorks/ui/input'
import { Textarea } from '@dorks/ui/textarea'
import { useArchiveDork } from '../lib/archive'
import { REPO_URL } from '@dorks/release'
import { copyFetched, copyText } from '../lib/contextMenu'
import { openExternal } from '../lib/desktop'
import { useChatPeople } from '../lib/share'
import { isDork } from '../lib/screenKind'
import { showPeopleMenu } from './ChatPeople'
import { Keys } from './Keys'
import { SEND_KEY } from './Reply'
import { AGENT_NAMES } from './SessionChat'
import { SettingsDialogHeader } from './settings/kit/dialog'
import { SettingsCheckboxLabel } from './settings/kit/fields'
import { PROSE_INPUT } from '@/lib/proseInput'

/*
 * A chat's menus: one short flat list of what a chat really does, no groups, no info marks, no submenu with a single row.
 *
 * The phone header's ••• (ChatHeaderMenuItems): Rename ⌥⌘R, Mark done ⇧⌘E (Restore once done), Stop session or Wake up, Copy ›, Send
 * feedback, Delete. Nothing under them: what a session is shows elsewhere (its sidebar icon, the composer's model).
 *
 * A sidebar row's right click (ChatRowMenuItems), the desktop's chat menu: Rename, Mark unread (or read), Mark done, Stop session or
 * Wake up, Copy ›, Add people, Send feedback, Delete. Marking done from the sidebar row's hover ✓ is the main way; the header has no archive button.
 *
 * Rename, Delete and Send feedback open their dialog from `ChatDialogsHost`, so it outlives the menu that asked for it.
 */

type Action = { label: string; icon: ComponentType; run: () => void; destructive?: boolean; shortcut?: string[] }
type Point = { x: number; y: number }

const MAC = SEND_KEY === '⌘'
/** The open chat's shortcuts (`useChatShortcuts`), as the menus print them (`Keys`). */
const RENAME_KEY = ['mod', 'alt', 'R']
const DONE_KEY = ['mod', 'shift', 'E']

const fail = (what: string) => (e: unknown) => toast.error(e instanceof Error ? e.message : `Could not ${what}`)

/** Why the last dork stays (the Worker's LAST_DORK, apps/cloud src/runtime/baseDork.ts): every member keeps at least one. */
const LAST_DORK = 'You need at least one dork, so your last one stays.'

/** Whether `dork` is its owner's last live dork, which can be neither marked done nor deleted. */
function useLastDork(dork: Dork | null | undefined) {
  const all = useDorks(false)
  if (!dork || !isDork(dork) || dork.archived) return false
  return (all ?? []).filter((d) => isDork(d) && !d.archived && d.createdBy === dork.createdBy).length <= 1
}

/** Every action a chat has right now, by name; one that does not apply (no PR, no branch, the wrong state) is undefined. */
function useChatActionSet(dork: Dork, link: () => string, at?: Point) {
  const { actions } = useDorksClient()
  const archive = useArchiveDork()
  const people = useChatPeople()
  const prs = (dork.prs?.length ? dork.prs : dork.prUrl ? [{ url: dork.prUrl }] : []).filter((p) => p.url)
  const lead = prs.at(-1)
  const branch = dork.repo && dork.branch ? dork.branch : undefined
  const last = useLastDork(dork)

  return {
    rename: { label: 'Rename', icon: PencilLineIcon, shortcut: RENAME_KEY, run: () => askChat('rename', dork) } as Action,
    markDone: (dork.archived
      ? { label: 'Restore', icon: ArchiveRestoreIcon, run: () => void archive(dork.id, false).catch(fail('restore the chat')) }
      : { label: 'Mark done', icon: CheckIcon, shortcut: DONE_KEY, run: () => (last ? toast(LAST_DORK) : void archive(dork.id).catch(fail('mark it done'))) }) as Action,
    lifecycle: lifecycleAction(dork, actions),
    copy: [
      { label: 'Link', icon: LinkIcon, run: () => copyText(link(), 'Link copied') },
      ...(branch ? [{ label: 'Branch name', icon: GitBranchIcon, run: () => copyText(branch, 'Branch name copied') }] : []),
      ...(lead ? [{ label: 'Pull request link', icon: GitPullRequestIcon, run: () => copyText(lead.url!, 'Pull request link copied') }] : []),
      // docs/debugging.md: a debug ID lets another chat's agent read this one, read-only, for 24 hours.
      {
        label: 'Debug ID',
        icon: BugIcon,
        run: () =>
          void copyFetched(actions.debugId(dork.id).then((r) => r.debugId)).then(
            () => toast('Debug ID copied', { description: 'Paste it into another chat to let its agent debug this one, read-only, for 24 hours.' }),
            fail('copy a debug ID'),
          ),
      },
    ] as Action[],
    markRead: dork.unread ? ({ label: 'Mark as read', icon: MailOpenIcon, run: () => void actions.markRead(dork.id).catch(fail('mark it read')) } as Action) : undefined,
    addPeople: people && at ? ({ label: 'Add people…', icon: UserPlusIcon, run: () => showPeopleMenu(at, dork) } as Action) : undefined,
    feedback: { label: 'Send feedback…', icon: MessageSquareWarningIcon, run: () => askChat('feedback', dork) } as Action,
    delete: { label: 'Delete', icon: Trash2Icon, destructive: true, run: () => (last ? toast(LAST_DORK) : askChat('delete', dork)) } as Action,
  }
}

type Actions = ReturnType<typeof useDorksClient>['actions']

/** Stop session while the agent works: it stops the turn. A message wakes a sleeping session. */
function lifecycleAction(dork: Dork, actions: Actions): Action | undefined {
  if (dork.archived || dork.state !== 'working') return undefined
  return { label: 'Stop worker', icon: CircleXIcon, run: () => void actions.interrupt(dork.id).catch(fail('stop the worker')) }
}

const present = <T,>(xs: (T | undefined | false)[]) => xs.filter(Boolean) as T[]

/** The header's •••: the chat's actions in one list. */
export function ChatHeaderMenuItems({ dork }: { dork: Dork }) {
  const a = useChatActionSet(dork, () => window.location.href)
  return (
    <>
      {present([a.rename, a.markDone, a.lifecycle]).map((x) => (
        <ActionRow key={x.label} action={x} />
      ))}
      <CopySub copy={a.copy} />
      <ActionRow action={a.feedback} />
      <ActionRow action={a.delete} />
    </>
  )
}

/** Copy ›: the chat's link, its branch and pull request when it has them, and a debug ID. */
function CopySub({ copy }: { copy: Action[] }) {
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger className={ICON_MUTED}>
        <CopyIcon />
        Copy
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="min-w-44">
        {copy.map((x) => (
          <ActionRow key={x.label} action={x} />
        ))}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}

/**
 * A sidebar row's right click: every action the header's ••• has (the desktop's only menu for a chat; the header button is the phone's),
 * plus what only the sidebar offers (Mark as read, Add people).
 */
export function ChatRowMenuItems({ dork, link, at, active }: { dork: Dork; link: () => string; at?: Point; active?: boolean }) {
  const a = useChatActionSet(dork, link, at)
  // Its keys show only on the open chat's row: they act on the open chat.
  const row = (x: Action) => <ActionRow key={x.label} action={x} noShortcut={!active} />
  return (
    <>
      {present([a.rename, a.markRead, a.markDone, a.lifecycle]).map(row)}
      <CopySub copy={a.copy} />
      {present([a.addPeople, a.feedback, a.delete]).map(row)}
    </>
  )
}

/** Grey icons beside black labels; a destructive row's stay red (the item's own destructive rule). */
const ICON_MUTED = '[&_svg]:text-muted-foreground'

function ActionRow({ action, noShortcut }: { action: Action; noShortcut?: boolean }) {
  return (
    <DropdownMenuItem variant={action.destructive ? 'destructive' : undefined} className={ICON_MUTED} onClick={action.run}>
      <action.icon />
      {action.label}
      {action.shortcut && !noShortcut && <Keys keys={action.shortcut} className="ml-auto" />}
    </DropdownMenuItem>
  )
}

/** The open chat's shortcuts the menus print: Rename (⌥⌘R) and Mark done (⇧⌘E). */
export function useChatShortcuts(dork: Dork | null | undefined) {
  const archive = useArchiveDork()
  const last = useLastDork(dork)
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
        if (last) toast(LAST_DORK)
        else void archive(dork.id).catch(fail('mark it done'))
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [dork, archive, last])
}

// ---- Rename, Delete and Send feedback: their dialogs, mounted once (ChatDialogsHost), so a menu that closes does not take them with it ----

type Ask = { kind: 'rename' | 'delete' | 'feedback'; id: string; title: string; key: number } | undefined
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

/** Opens a chat's Rename, Delete or Send feedback dialog after the menu has closed. */
const askChat = (kind: NonNullable<Ask>['kind'], dork: Dork) => setTimeout(() => setAsk({ kind, id: dork.id, title: dork.title, key: Date.now() }), 0)

/** Where Rename, Delete and Send feedback ask: mount once inside the app's client. Deleting the open chat leaves for a new session. */
export function ChatDialogsHost() {
  const current = useSyncExternalStore(subscribe, () => ask)
  const close = () => setAsk(undefined)
  if (current?.kind === 'rename') return <RenameDialog key={current.key} id={current.id} title={current.title} onClose={close} />
  if (current?.kind === 'delete') return <DeleteDialog key={current.key} id={current.id} onClose={close} />
  if (current?.kind === 'feedback') return <FeedbackDialog key={current.key} id={current.id} onClose={close} />
  return null
}

/**
 * The open chat's name in its header, renamable in place: it reads as plain text, shows a control's border on hover and becomes a
 * text field on click. Enter or clicking away saves, Escape puts the name back. The field sizes to the name, so it does not move.
 */
export function ChatTitle({ dork }: { dork: Dork }) {
  const { actions } = useDorksClient()
  const [draft, setDraft] = useState<string | undefined>(undefined)
  const value = draft ?? dork.title
  const save = () => {
    const next = draft?.trim()
    setDraft(undefined)
    if (next && next !== dork.title) void actions.renameDork(dork.id, next).catch(fail('rename the chat'))
  }
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      {isDork(dork) && dork.icon && <span aria-hidden>{dork.icon}</span>}
      {/* The hidden copy sizes the field to its text; both share padding and border so the text sits where plain text would. */}
      <span className="-mx-1.5 inline-grid min-w-0">
        <span aria-hidden className="invisible col-start-1 row-start-1 truncate border border-transparent px-1.5 whitespace-pre">
          {value || ' '}
        </span>
        <input
          aria-label="Chat name"
          value={value}
          maxLength={200}
          spellCheck={false}
          onFocus={(e) => {
            setDraft(dork.title)
            e.target.select()
          }}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={save}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur()
            if (e.key === 'Escape') {
              e.preventDefault()
              setDraft(dork.title)
              const el = e.currentTarget
              requestAnimationFrame(() => el.blur())
            }
          }}
          className="col-start-1 row-start-1 w-full min-w-0 truncate rounded-(--control-radius) border border-transparent bg-transparent px-1.5 py-0.5 outline-none hover:border-input focus:border-ring"
        />
      </span>
    </span>
  )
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
    <MountedDialog onClose={onClose}>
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
    </MountedDialog>
  )
}

function DeleteDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const { actions } = useDorksClient()
  const navigate = useNavigate()
  const { search } = useLocation()
  const [deleting, setDeleting] = useState(false)
  return (
    <MountedDialog onClose={onClose}>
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
    </MountedDialog>
  )
}

/**
 * Send feedback: what went wrong or what would be better, as a GitHub issue on Dorks' repository. The note is the issue; the session's
 * ID, agent, status and place come with it when the box is ticked, never its repository or messages.
 */
function FeedbackDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const dork = useDork(id) ?? undefined
  const [note, setNote] = useState('')
  const [attach, setAttach] = useState(true)
  const send = () => {
    openExternal(feedbackUrl(note.trim(), attach ? dork : undefined))
    onClose()
  }
  return (
    <MountedDialog onClose={onClose}>
      <DialogContent>
        <form
          className="contents"
          onSubmit={(e) => {
            e.preventDefault()
            if (note.trim()) send()
          }}
        >
          <SettingsDialogHeader title="Send feedback" description="Tell us what went wrong or what could be better. It opens as an issue on GitHub for you to post." />
          <div data-slot="dialog-body" className="flex flex-col gap-4">
            <Field>
              <FieldLabel htmlFor="feedback-note">What happened</FieldLabel>
              <Textarea
                id="feedback-note"
                {...PROSE_INPUT}
                autoFocus
                rows={4}
                value={note}
                placeholder="e.g. The agent stopped after opening the PR"
                onChange={(e) => setNote(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) e.currentTarget.form?.requestSubmit()
                }}
              />
            </Field>
            {dork && (
              <Field orientation="horizontal">
                <Checkbox id="feedback-attach" checked={attach} onCheckedChange={(v) => setAttach(v === true)} />
                <SettingsCheckboxLabel htmlFor="feedback-attach">Include this worker's ID, agent and status, not its messages</SettingsCheckboxLabel>
              </Field>
            )}
          </div>
          <DialogFooter>
            <DialogClose render={<Button variant="outline" size="sm" />}>Cancel</DialogClose>
            <Button type="submit" size="sm" disabled={!note.trim()}>
              Open on GitHub
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </MountedDialog>
  )
}

/** A new issue on Dorks' repository: the note's first line as its title, the note and (when given) the session's facts as its body. */
export function feedbackUrl(note: string, dork?: Dork) {
  const first = note.split('\n')[0]!.trim()
  const title = first.length > 72 ? `${first.slice(0, 71)}…` : first
  const body = [
    note,
    ...(dork
      ? [
          '',
          '---',
          `Worker: ${dork.id}`,
          `Agent: ${AGENT_NAMES[dork.provider]}${dork.agentModel || dork.model ? ` (${dork.agentModel ?? dork.model})` : ''}`,
          `Status: ${dork.state}`,
          `Where: ${dork.location ?? 'cloud'}`,
        ]
      : []),
  ].join('\n')
  return `${REPO_URL}/issues/new?title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`
}
