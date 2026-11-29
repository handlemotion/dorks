import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { CircleCheckIcon, CircleDashedIcon, CircleIcon, CircleMinusIcon, CircleXIcon, ExternalLinkIcon, LoaderCircleIcon, RocketIcon } from 'lucide-react'
import type { Block, ShipStage, ShipStageState, ShipView } from '@dorks/shared'
import { Trace, TraceIcon, TraceLine, TraceTitle } from '@dorks/ui/trace'
import { workedFor } from '../lib/duration'

// What a merged pull request set off (docs/shipping.md): the workflows on the merge commit, migrations, other apps' checks and
// deployments, as the server follows them. One card per PR, on the surface fill, where the merge happened in the thread. Merges that
// ship at the same time stack their cards together at the newest one; nothing is pinned or moved once the ships end.

/**
 * Cards in the thread (ships, builds, todos) bleed past the text column (`--card-bleed`, set on the transcript) by their inset, so
 * their outline sits just outside the column, what is inside lines up with the thread's text, and the sides are inset as much as the
 * top (10px inside the 1px border). Outside the transcript they keep the column and a 14px inset.
 */
export const CARD_BLEED = '-mx-[var(--card-bleed,0px)] w-[calc(100%+2*var(--card-bleed,0px))] px-[calc(var(--card-bleed,15px)-1px)]'

type ShipBlock = Extract<Block, { kind: 'ship' }>

/**
 * Ships that ran at the same time: a PR that merged while the previous ship was still watched joins its stack. Each stack sits at its
 * newest merge as one card per PR; the earlier merges' places show nothing. A ship that ran nothing (`quiet`) is a line of its own.
 */
function shipStacks(blocks: Block[]): ShipView[][] {
  const stacks: ShipView[][] = []
  for (const b of blocks) {
    if (b.kind !== 'ship' || b.ship.status === 'quiet') continue
    const last = stacks.at(-1)
    if (last?.some((s) => s.endedAt === undefined || s.endedAt >= b.ship.startedAt)) last.push(b.ship)
    else stacks.push([b.ship])
  }
  return stacks
}

/** Each ship's stack, by ship id. */
const StacksContext = createContext<Map<number, ShipView[]>>(new Map())

/** The transcript's ship stacks, worked out once per transcript rather than by every card. */
export function ShipStacks({ blocks, children }: { blocks: Block[]; children: ReactNode }) {
  const value = useMemo(() => new Map(shipStacks(blocks).flatMap((stack) => stack.map((s) => [s.id, stack] as const))), [blocks])
  return <StacksContext.Provider value={value}>{children}</StacksContext.Provider>
}

/** Line icons while a stage waits or runs, filled ones once it passed (green) or failed (red). One table, so the set can be swapped. */
export const STAGE_ICON: Record<ShipStageState, { icon: typeof CircleIcon; className: string; label: string }> = {
  pending: { icon: CircleDashedIcon, className: 'text-muted-foreground', label: 'Waiting' },
  running: { icon: LoaderCircleIcon, className: 'animate-spin text-muted-foreground motion-reduce:animate-none', label: 'Running' },
  // The stroke takes the card's fill, so the check and the x read as cut out of a filled circle.
  passed: { icon: CircleCheckIcon, className: 'fill-emerald-500 text-surface dark:fill-emerald-400', label: 'Passed' },
  failed: { icon: CircleXIcon, className: 'fill-red-500 text-surface dark:fill-red-400', label: 'Failed' },
  skipped: { icon: CircleMinusIcon, className: 'text-muted-foreground/60', label: 'Skipped' },
}

function headline(ship: ShipView) {
  const pr = `#${ship.number}`
  switch (ship.status) {
    case 'watching':
      return `Shipping ${pr}`
    case 'shipped':
      return `Shipped ${pr}`
    case 'failed':
      return `${pr} failed to ship`
    case 'stalled':
      return `${pr} still shipping after an hour`
    case 'quiet':
      return `Nothing ran after merging ${pr}`
  }
}

/** Ticks once a second while `on`, for the elapsed times of what is still running. */
export function useNow(on: boolean) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!on) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [on])
  return now
}

/** When the last stage finished: a settled ship took that long, not counting the quiet wait after it. */
function lastEnd(stages: ShipStage[], fallback: number) {
  const ends = stages.flatMap((s) => (s.endedAt !== undefined ? [s.endedAt] : []))
  return ends.length ? Math.max(...ends) : fallback
}

const host = (url: string) => url.replace(/^https?:\/\//, '').replace(/\/$/, '')

/**
 * A ship in the thread, where its PR merged: its card, or one line when the merge started nothing. Ships that ran at the same time
 * stack at the newest merge, one card each, oldest on top.
 */
export function ShipCard({ block }: { block: ShipBlock }) {
  const stacks = useContext(StacksContext)
  if (block.ship.status === 'quiet') return <ShipLine ship={block.ship} />
  const stack = stacks.get(block.ship.id) ?? [block.ship]
  if (stack.at(-1)!.id !== block.ship.id) return null
  if (stack.length === 1) return <ShipPanel ship={block.ship} />
  return (
    <div data-testid="ship-stack" className="my-1.5 flex flex-col gap-2">
      {stack.map((ship) => (
        <ShipPanel key={ship.id} ship={ship} stacked />
      ))}
    </div>
  )
}

function ShipLine({ ship }: { ship: ShipView }) {
  return (
    <Trace data-testid="ship-line" data-status={ship.status} className="my-1.5">
      <TraceLine className="text-(length:--text-message)">
        <TraceIcon>
          <RocketIcon />
        </TraceIcon>
        <TraceTitle>{headline(ship)}</TraceTitle>
      </TraceLine>
    </Trace>
  )
}

function ShipPanel({ ship, stacked = false }: { ship: ShipView; stacked?: boolean }) {
  const watching = ship.endedAt === undefined
  const now = useNow(watching)
  const { stages } = ship
  const time = watching ? workedFor(now - ship.startedAt) : stages.length ? workedFor(lastEnd(stages, ship.endedAt ?? ship.startedAt) - ship.startedAt) : undefined
  const live = stages.findLast((s) => s.kind === 'deployment' && s.state === 'passed' && s.environmentUrl)?.environmentUrl
  const bad = ship.status === 'failed' || ship.status === 'stalled'
  return (
    <section
      role={bad ? 'alert' : 'status'}
      aria-label={headline(ship)}
      data-testid="ship"
      data-status={ship.status}
      // pb-1.5: the last 28px row already leaves 4px under its text, so the card's text sits as far from its bottom edge as from its top.
      className={`${CARD_BLEED} ${stacked ? '' : 'my-1.5'} flex min-w-0 flex-col gap-2 rounded-[6px] border border-surface-line bg-surface pt-2.5 pb-1.5`}
    >
      <p className="flex min-w-0 items-center gap-3 text-xs text-muted-foreground">
        <span className={`min-w-0 truncate ${bad ? 'text-destructive' : ''}`}>{headline(ship)}</span>
        <span className="ml-auto flex shrink-0 items-center gap-1.5 tabular-nums">
          <a href={`https://github.com/${ship.repo}/commit/${ship.sha}`} target="_blank" rel="noreferrer" className="font-mono hover:text-foreground">
            {ship.sha.slice(0, 7)}
          </a>
          {live && (
            <>
              <span aria-hidden>·</span>
              <a href={live} target="_blank" rel="noreferrer" className="flex items-center gap-1 hover:text-foreground">
                {host(live)}
                <ExternalLinkIcon aria-hidden className="size-3" />
              </a>
            </>
          )}
          {time && (
            <>
              <span aria-hidden>·</span>
              <span>{time}</span>
            </>
          )}
        </span>
      </p>
      <ul className="flex min-w-0 flex-col">
        {stages.map((stage) => (
          <li key={stage.id}>
            <StageRow stage={stage} now={now} />
          </li>
        ))}
        {!stages.length && watching && (
          <li>
            <StageRow stage={{ id: 'waiting', kind: 'workflow', name: 'Waiting for workflows and deploys to start', state: 'pending' }} now={now} />
          </li>
        )}
      </ul>
    </section>
  )
}

function StageRow({ stage, now }: { stage: ShipStage; now: number }) {
  // The agent's note on its check is the point of that row: its own line under it, not a clipped detail.
  if (stage.kind === 'verify' && stage.detail) {
    return (
      <div className="flex min-w-0 flex-col pb-1">
        <StageRow stage={{ ...stage, detail: undefined }} now={now} />
        <p className="mt-1 pl-6 text-sm text-muted-foreground">{stage.detail}</p>
      </div>
    )
  }
  const look = STAGE_ICON[stage.state]
  const elapsed = stage.startedAt !== undefined && (stage.endedAt !== undefined || stage.state === 'running') ? workedFor((stage.endedAt ?? now) - stage.startedAt) : undefined
  const content = (
    <>
      {/* Optically placed: the circle sits 1px inside its box (so it lines up with the headline's left edge pulled back) and a 14px
          line's letters sit low in their box (so it comes down 1px to their middle). Offsets, so the name and the note keep their column. */}
      <look.icon aria-label={look.label} className={`relative top-px -left-px size-4 shrink-0 ${look.className}`} />
      <span className={`min-w-0 truncate ${stage.state === 'failed' ? 'text-destructive' : stage.state === 'pending' || stage.state === 'skipped' ? 'text-muted-foreground' : 'text-foreground'}`}>
        {stage.name}
      </span>
      {stage.detail && <span className="min-w-0 shrink truncate text-muted-foreground">{stage.detail}</span>}
      {elapsed && <span className="ml-auto shrink-0 pl-3 text-xs text-muted-foreground tabular-nums">{elapsed}</span>}
    </>
  )
  const cls = 'flex h-7 min-w-0 items-center gap-2 text-sm'
  return stage.url ? (
    <a href={stage.url} target="_blank" rel="noreferrer" data-stage={stage.state} className={`${cls} hover:[&>span:first-of-type]:underline`}>
      {content}
    </a>
  ) : (
    <div data-stage={stage.state} className={cls}>
      {content}
    </div>
  )
}
