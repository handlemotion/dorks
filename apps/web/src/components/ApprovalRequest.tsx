import { useContext } from 'react'
import { BotIcon, CircleSlashIcon, PlugIcon, RefreshCwIcon, SparklesIcon, TriangleAlertIcon, WrenchIcon } from '@dorks/ui/icons'
import { APPROVAL_RULES, type ApprovalDecision, type ApprovalKind, type Block } from '@dorks/shared'
import { useDork, useDorksClient } from '@dorks/client/react'
import { Button } from '@dorks/ui/button'
import { Trace, TraceIcon, TraceLine, TraceTitle } from '@dorks/ui/trace'
import { usePending } from '../lib/pending'
import { LocalAccessContext } from './LocalRequest'
import { CARD_FRAME } from './ShipCard'

// A dork asks to change its own setup (docs/self-config.md): a model or effort, the team's skills or MCP servers. While it waits, a card:
// what it wants, why, then Deny / Always allow / Allow once. Always allow keeps a rule for this dork (shown on the button's tooltip), so
// it does not ask about that kind again. Once answered, one line in the thread; the change itself shows in the dork's Details.

type ApprovalBlock = Extract<Block, { kind: 'approval' }>

export const APPROVAL_ICON: Record<ApprovalKind, typeof BotIcon> = { model: SparklesIcon, skill: WrenchIcon, connection: PlugIcon }

function outcome(b: ApprovalBlock) {
  if (b.status === 'denied') return `You denied: ${b.title}`
  if (b.status === 'replaced') return `Asked again: ${b.title}`
  if (b.status === 'failed') return `Could not apply: ${b.title}${b.error ? ` (${b.error})` : ''}`
  if (b.status === 'always') return `Always allowed: ${b.title}`
  return `Allowed: ${b.title}`
}

export function ApprovalRequestCard({ block }: { block: ApprovalBlock }) {
  if (block.status === 'pending') return <ApprovalPrompt block={block} />
  const Icon = block.status === 'denied' ? CircleSlashIcon : block.status === 'failed' ? TriangleAlertIcon : block.status === 'replaced' ? RefreshCwIcon : APPROVAL_ICON[block.request]
  return (
    <Trace data-testid="approval-request" data-status={block.status} className="my-1.5">
      <TraceLine role="status" status={block.status === 'failed' ? 'error' : undefined} className="text-(length:--text-message)" title={block.detail}>
        <TraceIcon>
          <Icon />
        </TraceIcon>
        <TraceTitle>{outcome(block)}</TraceTitle>
      </TraceLine>
    </Trace>
  )
}

function ApprovalPrompt({ block }: { block: ApprovalBlock }) {
  const ctx = useContext(LocalAccessContext)
  // A dork asks about itself: by its own name, not the agent it runs on.
  const dork = useDork(ctx?.dorkId ?? '')
  const agent = dork?.title || ctx?.agent || 'The dork'
  const { actions } = useDorksClient()
  const { run, pending } = usePending()
  const answer = (decision: ApprovalDecision) => ctx && void run(() => actions.decideApproval(ctx.dorkId, block.requestId, { decision }))
  const Icon = APPROVAL_ICON[block.request]
  return (
    <div
      role="alert"
      aria-label={`${agent} asks: ${block.title}`}
      data-testid="approval-request"
      data-status="pending"
      className={`${CARD_FRAME} my-1.5 flex min-w-0 flex-col gap-2.5 rounded-[6px] border border-surface-line bg-surface pt-2.5 pb-3`}
    >
      <div className="flex min-w-0 items-start gap-2">
        <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <div className="flex min-w-0 flex-col gap-1">
          <p className="text-sm font-medium text-foreground">
            {agent} wants to {block.title.charAt(0).toLowerCase() + block.title.slice(1)}
          </p>
          {block.reason && <p className="text-sm text-muted-foreground">{block.reason}</p>}
          {block.detail && <p className="text-xs text-muted-foreground">{block.detail}</p>}
        </div>
      </div>
      {ctx && (
        <div className="flex flex-wrap justify-end gap-1">
          <Button size="sm" variant="ghost" disabled={pending} onClick={() => answer('deny')}>
            Deny
          </Button>
          <Button size="sm" variant="outline" disabled={pending} title={`From now on: ${APPROVAL_RULES[block.request]}, without asking`} onClick={() => answer('always')}>
            Always Allow
          </Button>
          <Button size="sm" disabled={pending} onClick={() => answer('once')}>
            Allow Once
          </Button>
        </div>
      )}
    </div>
  )
}
