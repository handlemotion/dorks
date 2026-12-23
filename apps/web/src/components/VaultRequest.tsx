import { useContext } from 'react'
import { CircleSlashIcon, CreditCardIcon, GlobeLockIcon, KeyRoundIcon, LockIcon, StickyNoteIcon, TimerOffIcon, TriangleAlertIcon, UserRoundIcon, VaultIcon } from '@dorks/ui/icons'
import type { Block, VaultKind, VaultRequestItem } from '@dorks/shared'
import { useDorksClient } from '@dorks/client/react'
import { Button } from '@dorks/ui/button'
import { Trace, TraceIcon, TraceLine, TraceTitle } from '@dorks/ui/trace'
import { usePending } from '../lib/pending'
import { LocalAccessContext } from './LocalRequest'
import { CARD_FRAME } from './ShipCard'

// The agent asks to use, save or delete vault items (docs/vault.md). Every ask is a card: what it wants, the items by title with their
// kind and scope, its reason, then Deny / Allow. Nothing is allowed for later. Once answered, one line in the thread. The card never
// holds a value: an allowed use gives the session references, which the agent uses without reading.

type VaultBlock = Extract<Block, { kind: 'vault' }>

export const VAULT_KIND_ICON: Record<VaultKind, typeof KeyRoundIcon> = { secret: KeyRoundIcon, login: UserRoundIcon, card: CreditCardIcon, note: StickyNoteIcon }

const names = (items: VaultRequestItem[]) => items.map((i) => i.title).join(', ')
const where = (b: VaultBlock) => (b.items.every((i) => i.scope === 'personal') ? 'your personal vault' : b.items.every((i) => i.scope === 'shared') ? "the team's vault" : 'the vault')

function ask(b: VaultBlock, agent: string) {
  if (b.action === 'save' && b.items.some((i) => i.replaces)) return `${agent} wants to replace ${names(b.items)} in ${where(b)}`
  if (b.action === 'save') return `${agent} wants to save ${names(b.items)} to ${where(b)}`
  if (b.action === 'delete') return `${agent} wants to delete ${names(b.items)} from ${where(b)}`
  return `${agent} wants to use ${names(b.items)} from ${where(b)}`
}

function outcome(b: VaultBlock) {
  const what = names(b.items)
  if (b.status === 'denied') return `You denied ${b.action === 'use' ? 'using' : b.action === 'save' ? 'saving' : 'deleting'} ${what}`
  if (b.status === 'expired') return `Vault request for ${what} was not answered in time`
  if (b.status === 'failed') return `Could not ${b.action} ${what}${b.failure ? `: ${b.failure}` : ''}`
  if (b.action === 'save') return `Saved ${what} to ${where(b)}`
  if (b.action === 'delete') return `Deleted ${what} from ${where(b)}`
  return `Allowed ${what} for this worker`
}

export function VaultRequestCard({ block }: { block: VaultBlock }) {
  if (block.status === 'pending') return <VaultPrompt block={block} />
  const icon = block.status === 'denied' ? <CircleSlashIcon /> : block.status === 'expired' ? <TimerOffIcon /> : block.status === 'failed' ? <TriangleAlertIcon /> : <VaultIcon />
  return (
    <Trace data-testid="vault-request" data-status={block.status} className="my-1.5">
      <TraceLine
        role="status"
        status={block.status === 'failed' ? 'error' : undefined}
        className="text-(length:--text-message)"
        title={block.status === 'allowed' && block.action === 'use' ? 'The agent can use these values but never sees them' : block.reason}
      >
        <TraceIcon>{icon}</TraceIcon>
        <TraceTitle>{outcome(block)}</TraceTitle>
      </TraceLine>
    </Trace>
  )
}

/** Where a dork may send the values (a pi dork's card): every host, shown before Allow, since it can send them nowhere else. */
export function SecretHosts({ hosts }: { hosts?: string[] }) {
  if (!hosts?.length) return null
  return (
    <p data-testid="secret-hosts" className="flex min-w-0 items-start gap-1.5 text-xs text-muted-foreground">
      <GlobeLockIcon aria-hidden className="mt-0.5 size-3 shrink-0" />
      <span className="min-w-0">
        Only sent to <span className="font-mono break-all text-foreground">{hosts.join(', ')}</span> and their subdomains
      </span>
    </p>
  )
}

function VaultPrompt({ block }: { block: VaultBlock }) {
  const ctx = useContext(LocalAccessContext)
  const agent = ctx?.agent ?? 'The agent'
  const { actions } = useDorksClient()
  const { run, pending } = usePending()
  const answer = (allow: boolean) => ctx && void run(() => actions.decideVault(ctx.dorkId, block.requestId, { allow }))
  const destructive = block.action === 'delete'
  return (
    <div
      role="alert"
      aria-label={ask(block, agent)}
      data-testid="vault-request"
      data-status="pending"
      className={`${CARD_FRAME} my-1.5 flex min-w-0 flex-col gap-2.5 rounded-[6px] border border-surface-line bg-surface pt-2.5 pb-3`}
    >
      <div className="flex min-w-0 flex-col gap-1">
        <p className="text-sm font-medium text-foreground">{ask(block, agent)}</p>
        {block.reason && <p className="text-sm text-muted-foreground">{block.reason}</p>}
      </div>
      <ul className="flex min-w-0 flex-col gap-1">
        {block.items.map((i) => {
          const Icon = VAULT_KIND_ICON[i.kind]
          return (
            <li key={`${i.scope}:${i.name}`} className="flex min-w-0 flex-col gap-0.5 text-sm">
              <span className="flex min-w-0 items-center gap-2">
                <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 truncate text-foreground">{i.title}</span>
                <span className="shrink-0 text-xs text-muted-foreground capitalize">
                  {i.kind} · {i.scope}
                </span>
              </span>
              {i.sources?.length ? (
                // What a save keeps: each field and the session value that fills it, so Allow is never blind.
                <span className="pl-6 text-xs text-muted-foreground" data-testid="vault-sources">
                  {i.sources.map((s) => (
                    <span key={s.key} className="mr-3 inline-block font-mono">
                      {s.key} ← {s.from}
                    </span>
                  ))}
                </span>
              ) : null}
            </li>
          )
        })}
      </ul>
      <SecretHosts hosts={block.hosts} />
      {ctx && (
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant={destructive ? 'destructive' : 'default'} disabled={pending} onClick={() => answer(true)}>
            {destructive ? 'Delete' : 'Allow'}
          </Button>
          <Button size="sm" variant="outline" disabled={pending} onClick={() => answer(false)}>
            Deny
          </Button>
          {block.action === 'use' && (
            <p className="ml-auto flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
              <LockIcon aria-hidden className="size-3 shrink-0" />
              <span className="truncate">{agent} can use these in this worker but never sees them</span>
            </p>
          )}
        </div>
      )}
    </div>
  )
}
