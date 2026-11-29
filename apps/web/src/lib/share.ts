import { toast } from 'sonner'
import type { Person } from '@dorks/client'
import { useDorksClient } from '@dorks/client/react'
import { useTeamMembers, useTeamView } from '../components/Teammates'

/** What the people of a chat are read from: who started it and who was added to it (docs/cloud.md). */
export type PeopleChat = { id: string; createdBy?: Person; people?: Person[] }

export type PeopleEdit = { candidates: Person[]; has: (id: string) => boolean; toggle: (person: Person) => void }

/**
 * Who a chat in a team org is shared with, and how to change it: the chat bar's + and a sidebar row's Add people. `candidates` are the
 * teammates who could be in it (not you, not who started it), `has` says who is. Undefined outside a team org.
 */
export function useChatPeople(): ((chat: PeopleChat) => PeopleEdit) | undefined {
  const { team, isSelf } = useTeamView()
  const members = useTeamMembers()
  const { actions } = useDorksClient()
  if (!team) return undefined
  return (chat) => {
    const people = chat.people ?? []
    const has = (id: string) => people.some((p) => p.id === id)
    return {
      candidates: members.filter((m) => !isSelf(m.id) && m.id !== chat.createdBy?.id),
      has,
      toggle: (person) => {
        const added = !has(person.id)
        // The change shows at once (the client's optimistic edit); only a refusal says anything.
        void actions
          .setDorkPeople(chat.id, added ? [...people, person] : people.filter((p) => p.id !== person.id))
          .catch((e: unknown) => toast.error(e instanceof Error ? e.message : 'Could not change who is in this chat'))
      },
    }
  }
}
