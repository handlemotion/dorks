import { useErrorToast } from '../../lib/errorToast'
import { useMemo, useSyncExternalStore } from 'react'
import { BotIcon } from '@dorks/ui/icons'
import type { Block } from '@dorks/shared'
import { useOptionalDorksClient } from '@dorks/client/react'
import { MessageScroller, MessageScrollerContent, MessageScrollerProvider, MessageScrollerViewport } from '@dorks/ui/message-scroller'
import { ChatMessages } from '../ChatBlock'
import { EmptyState } from '../EmptyState'
import { ShimmerStatus } from '../ShimmerTitle'
import { useSeconds } from '../AgentStatus'
import { TopFade, panelThreadEdges, useSlidingFade } from '../TopFade'
import { usePhoneThread } from '../../phone/context'
import { workedFor } from '../../lib/duration'
import { progressStore, subagentOf, subagentThread } from '../../lib/progress'

/** The thread asked Chat details to open a subagent's chat (by its call's id): bumped per ask, so a panel mounted after still acts on it. */
let request = { n: 0, id: '' }
const listeners = new Set<() => void>()
export function requestAgent(id: string) {
  request = { n: request.n + 1, id }
  for (const l of listeners) l()
}
const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => void listeners.delete(l)
}
export const useAgentRequest = () =>
  useSyncExternalStore(
    subscribe,
    () => request,
    () => request,
  )

/** A subagent's tab name: what it was asked to do, in a few words. */
export function agentTitle(blocks: readonly Block[] | undefined, id: string): string {
  return (blocks && subagentOf(blocks, id)?.title) || 'Agent'
}

/**
 * A subagent's chat, in its own Chat details tab: its prompt, the calls it made (a run of them opens in Progress, like the thread's)
 * and its report, with what it is on while it runs. Read only: Claude takes no messages for a subagent while it works.
 */
export function AgentThread({ id, blocks }: { id: string; blocks: readonly Block[] }) {
  const actions = useOptionalDorksClient()?.actions
  const agent = useMemo(() => subagentOf(blocks, id), [blocks, id])
  const thread = useMemo(() => (agent ? subagentThread(blocks, agent) : []), [blocks, agent])
  const running = agent?.status === 'running'
  const now = useSeconds(running)
  const edges = panelThreadEdges(usePhoneThread())
  const { onScroll, fade } = useSlidingFade()
  useErrorToast(agent?.status === 'failed' ? `${agent.title} failed.` : undefined)
  if (!agent) return <EmptyState face="calm" title="This agent is not loaded" description="Its chat shows here once the part of the transcript that ran it is loaded." />
  return (
    <MessageScrollerProvider autoScroll defaultScrollPosition="end">
      <MessageScroller className={edges.scroller}>
        <MessageScrollerViewport aria-label={`Agent: ${agent.title}`} onScroll={onScroll} className="mask-none! [scrollbar-width:none]! [&::-webkit-scrollbar]:hidden">
          <MessageScrollerContent className={`w-full gap-(--thread-gap) px-6 ${edges.content} [--card-inset:11px]`} data-testid="agent-thread">
            <ChatMessages blocks={thread} imageUrl={actions?.imageUrl} agent={agent.title} working={running} onOpenSteps={(keys) => progressStore.show(keys)} />
            {running && (
              <p role="status" className="flex min-w-0 items-center gap-2 text-(length:--text-message) text-muted-foreground select-none">
                <BotIcon aria-hidden className="size-[15px] shrink-0" />
                <ShimmerStatus text={agent.step ?? 'Working'} className="min-w-0 truncate" />
                {agent.since !== undefined && <span className="shrink-0 text-muted-foreground/75 tabular-nums">{workedFor(now - agent.since)}</span>}
              </p>
            )}
            {!running && agent.status === 'failed' && (
              <p role="alert" className="text-sm text-muted-foreground">
                The agent failed.
              </p>
            )}
          </MessageScrollerContent>
        </MessageScrollerViewport>
        <TopFade {...fade} />
      </MessageScroller>
    </MessageScrollerProvider>
  )
}
