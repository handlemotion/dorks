import { Fragment, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { waitsOnOwner } from '../lib/chatWork'
import { Link } from '@tanstack/react-router'
import { BoxIcon, HammerIcon } from 'lucide-react'
import { cn } from '@dorks/ui/cn'
import type { Block, ChangeWhat, ChatRun, DraftChanges, RunStep } from '@dorks/shared'
import { toast } from 'sonner'
import { useDorksClient, useBuild } from '@dorks/client/react'
import { useRun } from './builds/useRun'
import { Button } from '@dorks/ui/button'
import { usePending } from '../lib/pending'
import { workedFor } from '../lib/duration'
import { CARD_BLEED, STAGE_ICON, useNow } from './ShipCard'
import { sizeOf, STEP_NAMES } from './builds/format'

// Builds in the thread (docs/builds.md), cards on the surface fill like the to-dos and the ship card, told apart by the icon heading
// them: the machine change an agent submitted (its note, Review and Approve), which becomes the image build it set off once approved,
// and the session's other runs (its trials) with their steps as they happen. The Builds page keeps the full review and the log.

type DraftBlock = Extract<Block, { kind: 'build' }>
type RunBlock = Extract<Block, { kind: 'buildRun' }>

// my-1.5: a card sits 18px from the text around it in a turn (12px gap plus 6px), so it never reads as part of a paragraph.
const CARD = `${CARD_BLEED} my-1.5 flex min-w-0 flex-col gap-2 rounded-[6px] border border-surface-line bg-surface pt-2.5`

/** The card's first line: what it is, then its state on the right. */
function Header({ icon: Icon, title, children }: { icon: typeof BoxIcon; title: string; children?: ReactNode }) {
  return (
    <p className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
      <Icon aria-hidden className="size-3.5 shrink-0" />
      <span className="min-w-0 truncate">{title}</span>
      <span className="ml-auto flex shrink-0 items-center gap-1.5 pl-3 tabular-nums">{children}</span>
    </p>
  )
}

const Sep = () => <span aria-hidden>·</span>

/**
 * The agent asked the owner to approve a change to its machine. While it waits: the note, a short diff of what it changes, then Review and
 * Approve on the right. Once approved, the image build it set off takes their place, its steps live (an animated switch), so the change
 * and its build are one card.
 */
export function BuildDraftCard({ block }: { block: DraftBlock }) {
  const waiting = waitsOnOwner(block)
  const state = draftState(block)
  const run = useChatRun(block.approved ? block.run : undefined)
  return (
    <section
      role={run?.status === 'failed' ? 'alert' : 'status'}
      aria-label={`Machine change to ${block.buildName}: ${run ? RUN_STATE[run.status] : state}`}
      data-testid="build-draft"
      data-state={state}
      data-run={run?.status}
      className={cn(CARD, 'pb-1.5')}
    >
      <Header icon={run ? HammerIcon : BoxIcon} title={`${run ? 'Building the machine' : 'Machine change'} · ${block.buildName}`}>
        {run ? <RunMeta run={run} /> : !waiting && <DecidedState block={block} state={state} />}
      </Header>
      {block.note && <p className="text-sm leading-5 text-foreground">{block.note}</p>}
      {block.approved === false && block.reason && <p className="text-sm leading-5 text-muted-foreground">{block.reason}</p>}
      <AutoHeight>
        {run ? (
          <div key="steps" className="animate-in duration-300 fade-in slide-in-from-bottom-1 motion-reduce:animate-none">
            <RunSteps run={run} />
          </div>
        ) : (
          // Its bottom padding is inside AutoHeight, so the card eases to the steps' tighter padding with the rest.
          <div key="change" className="flex min-w-0 flex-col gap-2 pb-1.5">
            {block.changes && <ChangeDiff changes={block.changes} />}
            {waiting && block.buildId && <Decide buildId={block.buildId} draftId={block.draftId} />}
          </div>
        )}
      </AutoHeight>
    </section>
  )
}

const draftState = (b: DraftBlock) => (b.approved === true ? 'Approved' : b.approved === false ? 'Rejected' : b.withdrawn ? 'Withdrawn' : 'Waiting for you')

/** Approved, Rejected or Withdrawn, for the header once the change is no longer waiting (while it waits, its buttons say so). */
function DecidedState({ block, state }: { block: DraftBlock; state: string }) {
  return <span className={cn(block.approved === true && 'text-emerald-700 dark:text-emerald-400', block.approved === false && 'text-destructive')}>{state}</span>
}

/** Review (the whole change on the Builds page) and Approve, on the right. Approve takes the version the Builds page would show. */
function Decide({ buildId, draftId }: { buildId: string; draftId: string }) {
  const { actions } = useDorksClient()
  const draft = useBuild(buildId)?.drafts.find((d) => d.id === draftId && d.status === 'submitted')
  const { run, pending, error } = usePending()
  const approve = () =>
    draft &&
    void run(async () => {
      const r = await actions.approveDraft(buildId, draftId, draft.updatedAt)
      if (r.missing.length) toast(`Approved. Fill in ${r.missing.join(', ')}, then build.`)
    })
  return (
    <div className="flex min-w-0 flex-col gap-2 pt-1">
      <div className="flex items-center justify-end gap-2">
        <Button size="sm" variant="outline" nativeButton={false} render={<Link to="/builds" search={{ build: buildId }} />}>
          Review
        </Button>
        <Button size="sm" disabled={!draft || pending} onClick={approve}>
          Approve
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-right text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}

/** Eases its height to its content's, so a card that changes what it shows grows or shrinks instead of jumping. */
function AutoHeight({ children }: { children: ReactNode }) {
  const inner = useRef<HTMLDivElement>(null)
  const [height, setHeight] = useState<number>()
  useLayoutEffect(() => {
    const el = inner.current
    if (!el) return
    const ro = new ResizeObserver(() => setHeight(el.offsetHeight))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return (
    <div style={{ height }} className="overflow-hidden transition-[height] duration-300 ease-out motion-reduce:transition-none">
      <div ref={inner} className="flow-root">
        {children}
      </div>
    </div>
  )
}

/** A trial stops after the setup; an image build checks for secrets and saves the image. */
const TRIAL_STEPS: RunStep[] = ['prepare', 'create', 'start', 'clone', 'setup']
const IMAGE_STEPS: RunStep[] = ['prepare', 'create', 'start', 'clone', 'setup', 'scan', 'save', 'finish']

type StepState = keyof typeof STAGE_ICON

/** Where each step stands, from the step the run is on (or stopped at). */
function stepStates(run: ChatRun, steps: RunStep[]): StepState[] {
  if (run.status === 'succeeded') return steps.map(() => 'passed')
  const at = run.step ? steps.indexOf(run.step) : -1
  return steps.map((_, i) => {
    if (at < 0 || i > at) return run.status === 'failed' || run.status === 'cancelled' ? 'skipped' : 'pending'
    if (i < at) return 'passed'
    return run.status === 'running' ? 'running' : run.status === 'failed' ? 'failed' : run.status === 'cancelled' ? 'skipped' : 'pending'
  })
}

const RUN_STATE: Record<ChatRun['status'], string> = { queued: 'Waiting to start', running: 'Running', succeeded: 'Succeeded', failed: 'Failed', cancelled: 'Cancelled' }

/** The transcript places the card and keeps its history. While it reports an active run, read progress from the build itself. */
function useChatRun(run: ChatRun): ChatRun
function useChatRun(run: ChatRun | undefined): ChatRun | undefined
function useChatRun(run: ChatRun | undefined): ChatRun | undefined {
  const live = run?.status === 'queued' || run?.status === 'running'
  const current = useRun(run?.buildId, live ? run.id : undefined)
  return run && current ? { ...run, ...current } : run
}

/** A run's state, how long it took and the link to its log, for a card's header. */
function RunMeta({ run }: { run: ChatRun }) {
  const live = run.status === 'queued' || run.status === 'running'
  const now = useNow(live)
  const took = run.startedAt ? workedFor((run.finishedAt ?? now) - run.startedAt) : undefined
  return (
    <>
      <span className={cn(run.status === 'failed' && 'text-destructive', run.status === 'succeeded' && 'text-emerald-700 dark:text-emerald-400')}>{RUN_STATE[run.status]}</span>
      {took && (
        <>
          <Sep />
          <span>{took}</span>
        </>
      )}
      <Sep />
      <Link to="/builds" search={{ build: run.buildId, run: run.id }} className="hover:text-foreground">
        Log
      </Link>
    </>
  )
}

/** A run's steps as they stand, and its error once it failed. */
function RunSteps({ run }: { run: ChatRun }) {
  const steps = run.kind === 'image' ? IMAGE_STEPS : TRIAL_STEPS
  const states = stepStates(run, steps)
  return (
    <>
      <ol aria-label="steps" className="flex min-w-0 flex-col">
        {steps.map((step, i) => {
          const look = STAGE_ICON[states[i]]
          return (
            <li key={step} data-step={states[i]} className="flex h-7 min-w-0 items-center gap-2 text-sm">
              <look.icon aria-label={look.label} className={`relative top-px -left-px size-4 shrink-0 ${look.className}`} />
              <span className={cn('min-w-0 truncate', states[i] === 'failed' ? 'text-destructive' : states[i] === 'pending' || states[i] === 'skipped' ? 'text-muted-foreground' : 'text-foreground')}>
                {STEP_NAMES[step]}
              </span>
            </li>
          )
        })}
      </ol>
      {run.status === 'failed' && run.error && (
        <pre data-selectable className="mt-2 mb-2 max-h-32 overflow-auto rounded-[4px] bg-destructive/[0.05] px-2.5 py-1.5 font-mono text-xs leading-5 whitespace-pre-wrap text-destructive">
          {run.error}
        </pre>
      )}
    </>
  )
}

/** A build run of this session (its trials, or an image build), its steps updating as the server reports them; the log is on the Builds page. */
export function BuildRunCard({ block }: { block: RunBlock }) {
  const run = useChatRun(block.run)
  const title = `${run.kind === 'image' ? 'Building the machine' : 'Trial run'} · ${run.buildName}`
  return (
    <section role={run.status === 'failed' ? 'alert' : 'status'} aria-label={`${title}: ${RUN_STATE[run.status]}`} data-testid="build-run" data-status={run.status} className={cn(CARD, 'pb-1.5')}>
      <Header icon={HammerIcon} title={title}>
        <RunMeta run={run} />
      </Header>
      <RunSteps run={run} />
    </section>
  )
}

/** A diff line; `~` is a variable (or, on cards from before the diffs were kept, a repository or service) that changed in place. */
type ChangeLine = { kind: ' ' | '+' | '-' | '…' | '~'; text: string }
type ChangeSection = { title?: string; lines: ChangeLine[] }

const MARK: Record<ChangeWhat, ChangeLine['kind']> = { Added: '+', Removed: '-', Changed: '~' }

/** Every part of the machine the change touches, as diff sections. A change to the setup script alone needs no title. */
function changeSections(c: DraftChanges): ChangeSection[] {
  const named = (title: string, items?: { name: string; what: ChangeWhat }[]) => (items?.length ? [{ title, lines: items.map((i) => ({ kind: MARK[i.what], text: i.name })) }] : [])
  const sections: ChangeSection[] = [
    ...(c.script ? [{ title: 'Setup script', lines: c.script.lines }] : []),
    // Cards from before the server kept these diffs have the names only.
    ...(c.sections ?? [...named('Repositories', c.repos), ...named('Services', c.services)]),
    ...named(
      'Variables',
      c.vars?.map((v) => ({ name: v.secret ? `${v.name} (secret)` : v.name, what: v.what })),
    ),
    ...(c.size
      ? [
          {
            title: 'Size',
            lines: [
              { kind: '-' as const, text: sizeOf(c.size.from).label },
              { kind: '+' as const, text: sizeOf(c.size.to).label },
            ],
          },
        ]
      : []),
  ]
  return sections.length === 1 && c.script ? [{ lines: c.script.lines }] : sections
}

/** A short window on the change's diff, taken when the agent submitted: it scrolls both ways, the Builds page has the whole thing. */
function ChangeDiff({ changes }: { changes: DraftChanges }) {
  const sections = changeSections(changes)
  if (!sections.length) return null
  return (
    <pre aria-label="machine changes" data-selectable className="max-h-44 overflow-auto rounded-[4px] border border-surface-line bg-foreground/[0.03] py-1.5 font-mono text-xs leading-5">
      {sections.map((s, n) => (
        <Fragment key={n}>
          {s.title && <span className={cn('block px-2.5 font-sans text-muted-foreground', n > 0 && 'mt-2')}>{s.title}</span>}
          {s.lines.map((l, i) => (
            <span
              key={i}
              className={cn(
                'block min-w-max px-2.5 whitespace-pre',
                l.kind === '+' && 'bg-emerald-600/[0.08] text-emerald-800 dark:text-emerald-300',
                l.kind === '-' && 'bg-destructive/[0.07] text-destructive',
                l.kind === '…' && 'text-muted-foreground/70',
              )}
            >
              {l.kind === '…' ? `⋯ ${l.text}` : `${l.kind} ${l.text}`}
            </span>
          ))}
        </Fragment>
      ))}
    </pre>
  )
}
