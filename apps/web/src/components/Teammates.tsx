import { useSyncExternalStore } from 'react'
import type { Me, Person } from '@dorks/client'
import { useOptionalDorksClient } from '@dorks/client/react'
import { Avatar, AvatarFallback, AvatarImage } from '@dorks/ui/avatar'
import { cn } from '@dorks/ui/cn'
import { isTeamOrg, useCloudPlace } from './CloudPlace'

// Team servers (docs/cloud.md): who sent each message, who started a chat, and who is looking at it right now. Only in a team org:
// a personal org (or this Mac with no cloud) has one person, so none of this shows there; and never for your own messages.

const noop = () => () => {}
const none = () => undefined

/** Who this client is to the server; undefined while loading, on an older server, or outside a client (design demos). */
export function useOptionalMe(): Me | undefined {
  const store = useOptionalDorksClient()?.me()
  return useSyncExternalStore(store?.subscribe ?? noop, store ? () => store.getSnapshot().data : none, store ? () => store.getSnapshot().data : none)
}

/** The id this client has in attribution and presence: its cloud user id (the local owner's once the cloud named them), else "owner". */
export const selfId = (me: Me | undefined) => me?.id ?? 'owner'

/**
 * Whether attribution shows here, and whether an id is you. It shows only while a team org is in use (the switcher's); in a
 * personal org everything is yours. You are this server's view of you (`/api/me`), your cloud account, or the local owner.
 */
export function useTeamView(): { team: boolean; identityKnown: boolean; isSelf: (id: string) => boolean } {
  const me = useOptionalMe()
  const place = useCloudPlace()
  const team = isTeamOrg(place?.org)
  const cloudId = place?.cloud?.user?.id
  const mine = new Set([selfId(me), cloudId, 'owner'].filter((x): x is string => !!x))
  return { team, identityKnown: !!(me?.id || cloudId), isSelf: (id) => mine.has(id) }
}

/** Up to two initials of a name. */
export const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('') || '?'

/**
 * People's pictures by user id: the members of the team org in use (their Dorks Cloud pictures, Settings › Account), and you. Messages
 * and presence name people by id and name only, so the picture is looked up here and follows a change at once.
 */
export function usePictures(): (id: string) => string | null {
  const place = useCloudPlace()
  const detail = useTeamDetail()
  const me = place?.cloud?.user
  return (id) => (me && me.id === id ? me.image : (detail?.members.find((m) => m.userId === id)?.user.image ?? null))
}

/** The team org in use with its members, read from Dorks Cloud; undefined while loading and outside a team org. */
function useTeamDetail() {
  const place = useCloudPlace()
  const org = place?.org && isTeamOrg(place.org) ? place.org : null
  const store = org ? place!.home.cloudOrg(org.id) : null
  return useSyncExternalStore(store?.subscribe ?? noop, store ? () => store.getSnapshot().data : none, store ? () => store.getSnapshot().data : none)
}

/** The members of the team org in use, by name; empty while loading and outside a team org. */
export function useTeamMembers(): Person[] {
  const detail = useTeamDetail()
  return (detail?.members ?? []).map((m) => ({ id: m.userId, name: m.user.name || m.user.email })).sort((a, b) => a.name.localeCompare(b.name))
}

/**
 * The name over a teammate's message. Pending messages and older unattributed messages have no `by`.
 * Wait for the viewer's identity so their own name cannot flash on a returning transcript.
 */
export function SenderName({ by }: { by?: Person }) {
  const { team, identityKnown, isSelf } = useTeamView()
  if (!team || !identityKnown || !by?.name || by.name === 'Owner' || isSelf(by.id)) return null
  return (
    <span className="inline-flex items-center gap-1.5 px-1 text-xs text-muted-foreground">
      <PersonAvatar person={by} size="xs" />
      {by.name}
    </span>
  )
}

/** A teammate's picture, round and small, or their initials on the muted fill while it loads or when they have none. */
export function PersonAvatar({ person, size = 'sm', className }: { person: Person; size?: 'sm' | 'xs'; className?: string }) {
  const picture = usePictures()(person.id)
  return (
    <Avatar size="sm" className={cn(size === 'xs' && 'size-4!', className)} aria-label={person.name}>
      {picture && <AvatarImage src={picture} alt="" />}
      <AvatarFallback className={size === 'xs' ? 'text-[8px]!' : 'text-[10px]!'}>{initials(person.name)}</AvatarFallback>
    </Avatar>
  )
}
