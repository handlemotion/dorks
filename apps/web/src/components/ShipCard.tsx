import { useEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ChevronRightIcon, CircleCheckFilledIcon, CircleDashedIcon, CircleIcon, CircleMinusIcon, CircleXFilledIcon, ExternalLinkIcon, LoaderCircleIcon, RocketIcon, XIcon } from '@dorks/ui/icons'
import type { Block, ShipStage, ShipStageState, ShipView } from '@dorks/shared'
import { Trace, TraceIcon, TraceLine, TraceTitle } from '@dorks/ui/trace'
import { workedFor } from '../lib/duration'
import { usePhoneThread } from '../phone/context'
import { postToHost } from '../phone/transport'

// What a merged pull request set off (docs/shipping.md): the workflows on the merge commit, migrations, other apps' checks and
// deployments, as the server follows them. One card per PR, on the surface fill, where the merge happened in the thread. A card never
// moves: other PRs merged around the same time keep their own places, so a merge shows only its own ship.

/**
 * Every card in the thread (ships, merges, builds, todos, asks, verification) sits exactly on the message column: its left edge is the
 * edge of the messages' text and bubbles, and it is never wider than the column. No negative margins. Inside, the sides are inset by
 * `--card-inset` (set on the transcript: 11px, the phone's 8px), the 1px border included; outside a transcript, 15px.
 */
export const CARD_FRAME = 'w-full max-w-full px-[calc(var(--card-inset,15px)-1px)]'

type ShipBlock = Extract<Block, { kind: 'ship' }>

/** Line icons while a stage waits or runs, filled ones once it passed (green) or failed (red). One table, so the set can be swapped. */
export const STAGE_ICON: Record<ShipStageState, { icon: typeof CircleIcon; className: string; label: string }> = {
  pending: { icon: CircleDashedIcon, className: 'text-muted-foreground', label: 'Waiting' },
  running: { icon: LoaderCircleIcon, className: 'animate-spin text-muted-foreground motion-reduce:animate-none', label: 'Running' },
  passed: { icon: CircleCheckFilledIcon, className: 'text-emerald-500 dark:text-emerald-400', label: 'Passed' },
  failed: { icon: CircleXFilledIcon, className: 'text-red-500 dark:text-red-400', label: 'Failed' },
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

/** Draws a verify stage's screenshot of the live page (its `image`, resolved to a URL); the thread passes its own openable image. */
type Shot = (stage: ShipStage & { image: string }) => ReactNode

/**
 * A ship in the thread, where its PR merged: its card, or one line when the merge started nothing. `shot`: how to draw the agent's
 * screenshot of the live page under its note (ship_verify); without it the card shows none.
 */
export function ShipCard({ block, shot }: { block: ShipBlock; shot?: Shot }) {
  const phone = usePhoneThread()
  if (block.ship.status === 'quiet') return <ShipLine ship={block.ship} />
  if (phone) return <PhoneShipRow ship={block.ship} shot={shot} />
  return <ShipPanel ship={block.ship} shot={shot} />
}

function shipSummaryIcon(ship: ShipView): ShipStageState {
  if (ship.status === 'failed' || ship.status === 'stalled') return 'failed'
  if (ship.status === 'shipped') return 'passed'
  return ship.stages.some((s) => s.state === 'running') ? 'running' : 'pending'
}

/** Single-row compact shipping card on phone that opens a bottom drawer showing all checks. */
function PhoneShipRow({ ship, shot }: { ship: ShipView; shot?: Shot }) {
  const [open, setOpen] = useState(false)
  const watching = ship.endedAt === undefined
  const now = useNow(watching)
  const { stages } = ship
  const time = watching ? workedFor(now - ship.startedAt) : stages.length ? workedFor(lastEnd(stages, ship.endedAt ?? ship.startedAt) - ship.startedAt) : undefined
  const passed = stages.filter((s) => s.state === 'passed').length
  const bad = ship.status === 'failed' || ship.status === 'stalled'
  const iconState = shipSummaryIcon(ship)
  const Icon = STAGE_ICON[iconState].icon

  const openDrawer = () => {
    postToHost({ kind: 'haptic', style: 'selection' })
    setOpen(true)
  }

  return (
    <>
      <button
        type="button"
        data-testid="ship"
        data-status={ship.status}
        onClick={openDrawer}
        className="my-1 flex w-full cursor-pointer items-center gap-2.5 rounded-[24px] bg-surface px-4 py-3 text-left transition-transform active:scale-[0.99]"
      >
        <Icon aria-label={STAGE_ICON[iconState].label} className={`size-4 shrink-0 ${STAGE_ICON[iconState].className}`} />
        <span className={`min-w-0 flex-1 truncate text-[14.5px] font-medium ${bad ? 'text-destructive' : 'text-foreground'}`}>{headline(ship)}</span>
        {stages.length > 0 && (
          <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
            {passed}/{stages.length}
          </span>
        )}
        {time && <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{time}</span>}
        <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground/70" />
      </button>

      {open &&
        createPortal(
          <div className="fixed inset-0 z-50 flex flex-col justify-end" role="dialog" aria-modal="true" aria-label={headline(ship)}>
            <div className="absolute inset-0 bg-black/35 backdrop-blur-[2px]" onClick={() => setOpen(false)} />
            <div className="relative z-10 max-h-[82dvh] overflow-y-auto rounded-t-[28px] bg-surface px-4 pt-3 pb-[max(env(safe-area-inset-bottom,16px),20px)]">
              <div className="mx-auto mb-3 h-1 w-9 rounded-full bg-border" />
              <div className="mb-2 flex items-center justify-between gap-2 px-1">
                <span className={`text-[16px] font-medium ${bad ? 'text-destructive' : 'text-foreground'}`}>{headline(ship)}</span>
                <button
                  type="button"
                  aria-label="Close shipping checks"
                  onClick={() => setOpen(false)}
                  className="inline-flex size-8 items-center justify-center rounded-full border border-border bg-surface text-foreground"
                >
                  <XIcon className="size-4" />
                </button>
              </div>
              <ShipPanel ship={ship} shot={shot} />
            </div>
          </div>,
          document.body,
        )}
    </>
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

function ShipPanel({ ship, shot }: { ship: ShipView; shot?: Shot }) {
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
      className={`${CARD_FRAME} my-1.5 flex min-w-0 flex-col gap-2 rounded-(--chat-card-radius,6px) border border-surface-line bg-surface pt-(--card-pt,10px) pb-(--card-pb,6px)`}
    >
      <p className="flex min-w-0 items-center gap-3 text-xs text-muted-foreground">
        <span className={`min-w-0 max-w-[45%] shrink-0 truncate ${bad ? 'text-destructive' : ''}`}>{headline(ship)}</span>
        <span className="ml-auto flex min-w-0 items-center gap-1.5 tabular-nums">
          <a href={`https://github.com/${ship.repo}/commit/${ship.sha}`} target="_blank" rel="noreferrer" className="shrink-0 font-mono hover:text-foreground">
            {ship.sha.slice(0, 7)}
          </a>
          {live && (
            <a href={live} target="_blank" rel="noreferrer" title={host(live)} className="flex min-w-0 max-w-48 items-center gap-1 rounded-full bg-foreground/[0.05] px-2 py-0.5 hover:text-foreground">
              <span className="truncate">{host(live)}</span>
              <ExternalLinkIcon aria-hidden className="size-3 shrink-0" />
            </a>
          )}
          {time && (
            <>
              <span aria-hidden className="shrink-0">
                ·
              </span>
              <span className="shrink-0">{time}</span>
            </>
          )}
        </span>
      </p>
      <ul className="flex min-w-0 flex-col">
        {stages.map((stage) => (
          <li key={stage.id}>
            <StageRow stage={stage} now={now} shot={shot} />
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

function StageRow({ stage, now, shot }: { stage: ShipStage; now: number; shot?: Shot }) {
  // The agent's note on its check is the point of that row: its own line under it, not a clipped detail; its screenshot of the live
  // page (ship_verify) under the note, so the card shows what shipped.
  const image = stage.kind === 'verify' && stage.image && shot ? shot({ ...stage, image: stage.image }) : null
  if (stage.kind === 'verify' && (stage.detail || image)) {
    return (
      <div className="flex min-w-0 flex-col pb-1">
        <StageRow stage={{ ...stage, detail: undefined, image: undefined }} now={now} />
        {stage.detail && <p className="mt-1 pl-6 text-sm text-muted-foreground">{stage.detail}</p>}
        {image && (
          <div data-testid="ship-shot" className="mt-2 min-w-0 pl-6">
            {image}
          </div>
        )}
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
