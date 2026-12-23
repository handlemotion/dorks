import { useSyncExternalStore } from 'react'
import { UserPlusIcon } from '@dorks/ui/icons'
import { cn } from '@dorks/ui/cn'
import type { Person } from '@dorks/client'
import { useDorks, usePresence } from '@dorks/client/react'
import { Button } from '@dorks/ui/button'
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuGroup, DropdownMenuLabel, DropdownMenuTrigger } from '@dorks/ui/dropdown-menu'
import { openContextMenu } from '../lib/contextMenu'
import { useChatPeople, type PeopleChat, type PeopleEdit } from '../lib/share'
import { BAR_BUTTON } from './PreviewBrowser'
import { PersonAvatar, useTeamView } from './Teammates'
import { Tip } from './Tip'

// Who is in a chat of a team org (docs/cloud.md), in its bar: who started it, who was added, and anyone else looking at it now. Faces
// overlap; whoever is not looking at the chat right now is dimmed. The + after them adds a teammate, as Add people does from the
// sidebar row's right-click menu. Nothing of it shows outside a team org, and you are never one of the faces.

const SHOWN = 3
const RING = 'ring-2 ring-background'

/** The chat bar's people: up to three faces, `+n` for the rest, then + to add someone. */
export function ChatPeople({ chat }: { chat: PeopleChat }) {
  const viewers = usePresence(chat.id)
  const { team, isSelf } = useTeamView()
  const edit = useChatPeople()?.(chat)
  if (!team) return null
  const here = new Set(viewers.map((v) => v.id))
  const seen = new Set<string>()
  const faces = [...(chat.createdBy ? [chat.createdBy] : []), ...(chat.people ?? []), ...viewers]
    .filter((p) => !isSelf(p.id) && !seen.has(p.id) && seen.add(p.id))
    // Who is here comes first: the faces you see at a glance are the live ones.
    .sort((a, b) => Number(here.has(b.id)) - Number(here.has(a.id)))
  const shown = faces.slice(0, SHOWN)
  const rest = faces.slice(SHOWN)
  // Nobody to show or add: no empty group holding the header's buttons apart.
  if (!faces.length && !edit?.candidates.length) return null
  const label = (p: Person) => `${p.name}${p.id === chat.createdBy?.id ? ', started it' : ''}${here.has(p.id) ? ', here now' : ''}`
  return (
    <div role="group" aria-label="People in this chat" className="mr-0.5 flex items-center gap-0.5">
      {faces.length > 0 && (
        <div
          className="flex items-center px-1"
          onContextMenu={(e) => {
            const id = (e.target as Element).closest('[data-person]')?.getAttribute('data-person')
            const person = edit && chat.people?.find((p) => p.id === id)
            if (person) openContextMenu(e, [{ label: `Remove ${person.name}`, onSelect: () => edit.toggle(person) }])
          }}
        >
          {shown.map((p) => (
            <Tip key={p.id} label={label(p)}>
              <span data-person={p.id} tabIndex={0} aria-label={label(p)} className="-ms-1.5 flex rounded-full outline-none first:ms-0 focus-visible:outline-2 focus-visible:outline-ring">
                <PersonAvatar person={p} className={cn(RING, 'transition-[opacity,filter] duration-150 motion-reduce:transition-none', !here.has(p.id) && 'opacity-45 grayscale')} />
              </span>
            </Tip>
          ))}
          {rest.length > 0 && (
            <Tip label={rest.map(label).join(' · ')}>
              <span
                tabIndex={0}
                className={cn(
                  '-ms-1.5 grid size-6 place-items-center rounded-full bg-muted text-[10px] text-muted-foreground tabular-nums outline-none focus-visible:outline-2 focus-visible:outline-ring',
                  RING,
                )}
              >
                +{rest.length}
              </span>
            </Tip>
          )}
        </div>
      )}
      {edit && edit.candidates.length > 0 && (
        <DropdownMenu>
          <Tip label="Add people">
            <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" className={BAR_BUTTON} aria-label="Add people" />}>
              <UserPlusIcon />
            </DropdownMenuTrigger>
          </Tip>
          <DropdownMenuContent align="end" className="w-max min-w-48">
            <PeopleItems edit={edit} />
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  )
}

/** The team's members as checks: checked ones are in the chat; picking one adds or removes them and keeps the menu open. */
function PeopleItems({ edit }: { edit: PeopleEdit }) {
  return (
    <DropdownMenuGroup>
      <DropdownMenuLabel>Add people</DropdownMenuLabel>
      {!edit.candidates.length && <DropdownMenuLabel className="font-normal text-muted-foreground">No one else is in the team yet</DropdownMenuLabel>}
      {edit.candidates.map((p) => (
        <DropdownMenuCheckboxItem key={p.id} checked={edit.has(p.id)} onCheckedChange={() => edit.toggle(p)}>
          <PersonAvatar person={p} size="xs" />
          {p.name}
        </DropdownMenuCheckboxItem>
      ))}
    </DropdownMenuGroup>
  )
}

// A sidebar row's Add people: the right-click menu (native in the desktop app) has no checks, so its item opens this menu at the pointer.
type Open = { at: { x: number; y: number }; chat: PeopleChat; key: number } | undefined
let open: Open
const listeners = new Set<() => void>()
const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => void listeners.delete(l)
}
const setOpen = (next: Open) => {
  open = next
  for (const l of listeners) l()
}

/** Shows the Add people menu for `chat` at `at` (the right click that asked for it). */
export const showPeopleMenu = (at: { x: number; y: number }, chat: PeopleChat) => setOpen({ at, chat, key: Date.now() })

/** Where `showPeopleMenu` opens; mount once inside the app's client (the sidebar). */
export function PeopleMenuHost() {
  const menu = useSyncExternalStore(subscribe, () => open)
  // The row as it is now, so a check shows the change at once (the list's optimistic edit).
  const live = useDorks()?.find((d) => d.id === menu?.chat.id)
  const edit = useChatPeople()?.(live ?? menu?.chat ?? { id: '' })
  if (!menu || !edit) return null
  const { x, y } = menu.at
  const anchor = { getBoundingClientRect: () => DOMRect.fromRect({ x, y, width: 0, height: 0 }) }
  return (
    <DropdownMenu key={menu.key} open onOpenChange={(o) => !o && setOpen(undefined)} modal={false}>
      <DropdownMenuContent anchor={anchor} sideOffset={2} className="w-max min-w-48">
        <PeopleItems edit={edit} />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
