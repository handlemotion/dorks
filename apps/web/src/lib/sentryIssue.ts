import type { Block } from '@dorks/shared'

export type SentryIssue = { url: string; id: string }

const SENTRY_ISSUE = /https:\/\/(?:[\w-]+\.)*sentry\.io\/(?:organizations\/[\w-]+\/)?issues\/(\d+)\/?/

/** The Sentry issue a routine started this worker on: its link in the first message, if there is one. */
export function sentryIssueOf(blocks: readonly Block[]): SentryIssue | undefined {
  const first = blocks.find((b) => b.kind === 'user')
  const match = first?.kind === 'user' ? SENTRY_ISSUE.exec(first.text) : null
  return match ? { url: match[0], id: match[1] } : undefined
}
