import type { Dispatch, SetStateAction } from 'react'
import type { DorksClient } from '@dorks/client'
import type { ThreadActions } from './CommentThread'

/** Apply comment mutations and dismiss a thread when it is resolved or deleted. */
export function threadActions(client: DorksClient, sessionId: string, setActive: Dispatch<SetStateAction<string | null>>): ThreadActions {
  return {
    reply: (thread, body) => client.actions.replyComment(sessionId, thread, body),
    resolve: async (thread, resolved) => {
      await client.actions.changeComment(sessionId, thread, { resolved })
      if (resolved) setActive(null)
    },
    edit: (comment, body) => client.actions.changeComment(sessionId, comment, { body }),
    remove: async (comment) => {
      await client.actions.deleteComment(sessionId, comment)
      setActive((active) => (active === comment ? null : active))
    },
  }
}
