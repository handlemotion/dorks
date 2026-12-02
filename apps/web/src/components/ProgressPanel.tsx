import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { BotIcon, CheckIcon, ChevronDownIcon, ChevronUpIcon, CopyIcon, ListFilterIcon, MessageSquareIcon, MessageSquareTextIcon, PauseIcon, PlayIcon, SearchIcon, XIcon } from 'lucide-react'
import { MultiFileDiff } from './diffs'
import { useTheme } from 'next-themes'
import { Button } from '@dorks/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@dorks/ui/dropdown-menu'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@dorks/ui/input-group'
import { ResizablePanel, ResizablePanelGroup } from '@dorks/ui/resizable'
import { usePanelRef } from 'react-resizable-panels'
import { PanelResizeHandle } from '@dorks/ui/panel-resize-handle'
import { Skeleton } from '@dorks/ui/skeleton'
import { copyText, openContextMenu, type ContextMenuItem } from '../lib/contextMenu'
import {
  matchesFilter,
  progressStore,
  stepEdits,
  stepInputText,
  stepKind,
  stepStatus,
  toolStep,
  useProgress,
  type ProgressStep,
  type ProgressTask,
  type ProgressToolBlock,
  type ProgressTurn,
  type StepEdit,
} from '../lib/progress'
import { AgentMarkdown } from './ChatBlock'
import { hookLine } from '../lib/hooks'
import { EmptyState } from './EmptyState'
import { BAR_BUTTON } from './PreviewBrowser'
import { TOOL_KIND_ICONS } from './toolIcons'
import { Tip } from './Tip'
import { countCompletedTasks, TodoLabel, TodoList } from './TodoCard'
import { requestAgent } from './chat-details/AgentThread'

/** Ready filters for the menu beside the search box: each adds its term to the query (or takes it out again). */
const FILTERS = [
  { label: 'Commands', term: 'type:shell' },
  { label: 'Edits', term: 'type:edit' },
  { label: 'Messages', term: 'type:message' },
  { label: 'Failed', term: 'status:failed' },
  { label: 'Hide messages', term: '-type:message' },
]

const DETAIL_KEY = 'dorks.progress-detail-size'
const DEFAULT_DETAIL_SIZE = '45%'
const TASKS_KEY = 'dorks.progress-tasks-size'
const DEFAULT_TASKS_SIZE = '25%'
const TASKS_HEADER_HEIGHT = '2.5rem'

/**
 * The lower panels remember independent heights, including when a panel is swapped out or the group shows only steps.
 */
function savedPanelSize(key: string, defaultSize: string): string {
  try {
    const n = Number(localStorage.getItem(key))
    return n > 0 && n < 100 ? `${n}%` : defaultSize
  } catch {
    return defaultSize
  }
}

function savePanelSize(key: string, size: number | undefined) {
  if (size === undefined) return
  try {
    localStorage.setItem(key, String(size))
  } catch {
    /* private mode: keep the default */
  }
}

/** The search box's buttons: 24px, the controls' 6px radius. */
const ADDON_BUTTON = 'rounded-(--control-radius)'

/** "now", "4m", "2h", "3d": how long ago a step ran, for its row. */
function ago(at: number | undefined, now: number) {
  if (at === undefined) return ''
  const m = Math.floor((now - at) / 60_000)
  if (m < 1) return 'now'
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`
}

/**
 * Scrolls the steps list (only it) to show a row. `scrollIntoView` also scrolls every clipped ancestor, the app's own frame included,
 * which shifts the whole window out of place. A row scrolled up into view stops under the pinned prompt (32px), not behind it.
 */
const PINNED_HEADER = 32
function scrollWithin(scroller: HTMLElement, row: HTMLElement, block: 'center' | 'nearest') {
  const view = scroller.getBoundingClientRect()
  const box = row.getBoundingClientRect()
  const top = box.top - view.top + scroller.scrollTop
  if (block === 'center') scroller.scrollTop = top - (scroller.clientHeight - box.height) / 2
  else if (box.top < view.top + PINNED_HEADER) scroller.scrollTop = top - PINNED_HEADER
  else if (box.bottom > view.bottom) scroller.scrollTop = top + box.height - scroller.clientHeight
}

/** A minute clock, so the rows' "4m" moves on without a render each second. */
function useNow() {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 60_000)
    return () => window.clearInterval(t)
  }, [])
  return now
}

/**
 * The chat's progress, in Chat details: every step the agent took, grouped under the message it answered. Each prompt is a header
 * that stays pinned while its steps scroll under it; each step is one 24px row (a command or path in mono, a message by its first
 * line) with a status dot and how long ago it ran. Selecting a step opens its detail in a resizable lower panel (its input or diff, and its output);
 * with nothing selected (Escape) the foot shows the agent's tasks. A search box filters the steps (`type:shell`, `-status:failed`).
 * A running chat stays scrolled to its newest step while the owner is at the bottom; Play beside the filter also selects each new step
 * as it lands, until the owner picks one.
 */
export function ProgressPanel({ turns, tasks = [] }: { turns: readonly ProgressTurn[]; tasks?: readonly ProgressTask[] }) {
  const [query, setQuery] = useState('')
  // Live: Progress follows the agent, selecting each new step as it lands (its detail open at the foot). Picking a step pauses it.
  const [live, setLive] = useState(false)
  const scroller = useRef<HTMLDivElement>(null)
  const detail = usePanelRef()
  const taskPanel = usePanelRef()
  const [tasksOpen, setTasksOpen] = useState(true)
  const atEnd = useRef(true)
  const now = useNow()
  const { selectedKey, highlighted, reveal } = useProgress()
  // Turns the owner folded: their message stays, the steps under it hide (and the arrows skip them).
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set())
  const setFolded = useCallback(
    (key: string, fold: boolean) =>
      setCollapsed((prev) => {
        if (prev.has(key) === fold) return prev
        const next = new Set(prev)
        if (fold) next.add(key)
        else next.delete(key)
        return next
      }),
    [],
  )
  const turnOf = (stepKey: string | null | undefined) => (stepKey ? turns.find((t) => t.steps.some((s) => s.key === stepKey))?.key : undefined)
  // Unfiltered, the turns are the ones given (not copies), so a turn's group redraws only when that turn changed.
  const shown = useMemo(
    () => (query.trim() ? turns.map((turn) => ({ ...turn, steps: turn.steps.filter((s) => matchesFilter(s.block, query)) })) : turns).filter((t) => t.steps.length > 0),
    [turns, query],
  )
  const visible = shown.flatMap((t) => (collapsed.has(t.key) ? [] : t.steps))
  const count = turns.reduce((n, t) => n + t.steps.length, 0)
  const selectedIndex = visible.findIndex((s) => s.key === selectedKey)
  const selected = visible[selectedIndex]

  // Follow a running chat: new steps keep the list at its end, unless the owner scrolled up to read.
  useLayoutEffect(() => {
    const el = scroller.current
    if (el && atEnd.current) el.scrollTop = el.scrollHeight
  }, [count])
  // A tool line or the status line in the thread brings its steps into view, centred so the pinned prompt never covers them. A filter
  // that hides the step is cleared first, or the thread's click would seem to do nothing; the scroll then waits for the rows.
  const revealed = useRef(false)
  useEffect(() => {
    if (!selectedKey) return
    revealed.current = true
    // The owner asked for this step: stop following the agent, or the next step would take its place.
    setLive(false)
    const step = turns.flatMap((t) => t.steps).find((s) => s.key === selectedKey)
    if (step && query.trim() && !matchesFilter(step.block, query)) setQuery('')
    const turn = turnOf(selectedKey)
    if (turn) setFolded(turn, false)
  }, [reveal]) // eslint-disable-line react-hooks/exhaustive-deps -- only when the thread asks, not on every pick
  useEffect(() => {
    if (!revealed.current || !selectedKey) return
    const row = scroller.current?.querySelector<HTMLElement>(`[data-step-key="${CSS.escape(selectedKey)}"]`)
    if (!row) return
    revealed.current = false
    atEnd.current = false
    scrollWithin(scroller.current!, row, 'center')
    // `collapsed`: a step in a folded turn has no row until the turn opens (the reveal above opens it); try again then.
  }, [reveal, query, collapsed]) // eslint-disable-line react-hooks/exhaustive-deps -- only when the thread asks, not on every pick
  // The selected row stays in view as the arrows move it (a clicked row is already in view: the list stays where it is).
  const clicked = useRef(false)
  useEffect(() => {
    if (clicked.current) return void (clicked.current = false)
    const el = scroller.current
    const row = selectedKey ? el?.querySelector<HTMLElement>(`[data-step-key="${CSS.escape(selectedKey)}"]`) : null
    if (el && row) scrollWithin(el, row, 'nearest')
  }, [selectedKey])

  const latestKey = turns.at(-1)?.steps.at(-1)?.key
  useEffect(() => {
    if (!live || !latestKey) return
    const turn = turns.at(-1)?.key
    if (turn) setFolded(turn, false)
    progressStore.select(latestKey)
    atEnd.current = true
    const el = scroller.current
    if (el) el.scrollTop = el.scrollHeight
  }, [live, latestKey])
  const select = (key: string | null) => {
    setLive(false)
    progressStore.select(key)
  }
  const pick = (index: number) => {
    const step = visible[Math.max(0, Math.min(index, visible.length - 1))]
    if (step) select(step.key)
  }
  const toggleTerm = (term: string) =>
    setQuery((q) =>
      q.split(/\s+/).includes(term)
        ? q
            .split(/\s+/)
            .filter((t) => t && t !== term)
            .join(' ')
        : `${q.trim()} ${term}`.trim(),
    )

  // A step in the list was clicked. Stable, so a turn's group redraws only when its own steps change.
  const latestSelect = useRef<(key: string) => void>(() => {})
  latestSelect.current = (key: string) => {
    clicked.current = key !== selectedKey
    // Opening the detail lays the list out again, which drops its scroll: put it back once that settles.
    const el = scroller.current
    const top = el?.scrollTop ?? 0
    select(key)
    if (el && !selected) requestAnimationFrame(() => requestAnimationFrame(() => (el.scrollTop = top)))
  }
  const selectStep = useCallback((key: string) => latestSelect.current(key), [])
  const selectedTurn = turnOf(selectedKey)
  const stepsWindow = useStepsWindow(shown, selectedTurn, scroller)

  if (count === 0) return <EmptyState figure="stack" title="No steps yet" description="Each tool the agent uses in this chat shows here, under the message it answered." />
  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      onKeyDown={(e) => {
        if ((e.target as HTMLElement).closest('input, [role=menu], [role=separator], [data-progress-tasks]')) return
        if (e.key === 'Escape' && selected) {
          e.preventDefault()
          select(null)
        } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault()
          pick(selectedIndex < 0 ? (e.key === 'ArrowDown' ? 0 : visible.length - 1) : selectedIndex + (e.key === 'ArrowDown' ? 1 : -1))
        }
      }}
    >
      <div className="shrink-0 px-(--details-edge) py-2.5">
        {/* Icons in line with the tab icons above: the search box at the tabs' edge, the last button centred under the hide button. */}
        {/* Outlined with no fill, like the composer. */}
        <InputGroup className="h-[30px] rounded-(--control-radius) border-border bg-transparent dark:bg-transparent">
          <InputGroupAddon className="pl-2">
            <SearchIcon className="size-3.5" />
          </InputGroupAddon>
          <InputGroupInput
            aria-label="Search or filter steps"
            placeholder="Search or filter (type:shell, -status:failed)…"
            value={query}
            onChange={(e) => setQuery(e.currentTarget.value)}
            className="text-sm"
          />
          <InputGroupAddon align="inline-end" className="gap-0.5 pr-[6px]">
            {query && (
              <InputGroupButton size="icon-xs" className={ADDON_BUTTON} aria-label="Clear the filter" onClick={() => setQuery('')}>
                <XIcon className="size-3.5" />
              </InputGroupButton>
            )}
            <Tip label={live ? 'Pause' : 'Follow the latest step'}>
              <InputGroupButton
                size="icon-xs"
                className={`${ADDON_BUTTON} ${live ? 'text-brand hover:text-brand' : ''}`}
                aria-label={live ? 'Pause' : 'Follow the latest step'}
                aria-pressed={live}
                onClick={() => setLive(!live)}
              >
                {live ? <PauseIcon className="size-3.5" /> : <PlayIcon className="size-3.5" />}
              </InputGroupButton>
            </Tip>
            <DropdownMenu>
              <Tip label="Filters">
                <DropdownMenuTrigger render={<InputGroupButton size="icon-xs" className={ADDON_BUTTON} aria-label="Filters" />}>
                  <ListFilterIcon className="size-3.5" />
                </DropdownMenuTrigger>
              </Tip>
              <DropdownMenuContent align="end" className="w-48">
                <DropdownMenuGroup>
                  <DropdownMenuLabel>Show</DropdownMenuLabel>
                  {FILTERS.map((f) => (
                    <DropdownMenuItem key={f.term} onClick={() => toggleTerm(f.term)}>
                      <span className="flex-1">{f.label}</span>
                      {query.split(/\s+/).includes(f.term) && <CheckIcon />}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          </InputGroupAddon>
        </InputGroup>
      </div>
      {/* The steps are always the group's first panel, so selecting one never remounts the list (its scroll stays). */}
      <ResizablePanelGroup
        orientation="vertical"
        className="min-h-0 flex-1"
        onLayoutChanged={(sizes) => {
          savePanelSize(DETAIL_KEY, sizes.detail)
          if (taskPanel.current && !taskPanel.current.isCollapsed()) savePanelSize(TASKS_KEY, sizes.tasks)
        }}
      >
        <ResizablePanel id="steps" minSize={96}>
          <div
            ref={scroller}
            role="listbox"
            aria-label="Steps"
            tabIndex={0}
            aria-activedescendant={selected ? `step-${selected.key}` : undefined}
            onScroll={(e) => {
              const el = e.currentTarget
              atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24
            }}
            className="h-full overflow-y-auto pb-2 outline-none [overflow-anchor:none]"
          >
            {shown.length === 0 ? (
              <p className="px-(--details-text) py-3 text-sm text-muted-foreground">No steps match.</p>
            ) : (
              <>
                {stepsWindow.start > 0 && <EarlierSteps root={scroller} start={stepsWindow.start} onShow={stepsWindow.showEarlier} />}
                {stepsWindow.drawn.map((turn) => (
                  <TurnGroup
                    key={turn.key}
                    turn={turn}
                    folded={collapsed.has(turn.key)}
                    now={now}
                    selectedKey={turn.key === selectedTurn ? selectedKey : null}
                    highlighted={highlighted}
                    onFold={setFolded}
                    onSelect={selectStep}
                  />
                ))}
              </>
            )}
          </div>
        </ResizablePanel>
        {selected ? (
          <>
            {/* The detail's top edge: the side panels' grip, laid down. A click puts the detail back to its default height. */}
            <PanelResizeHandle axis="y" aria-label="Resize steps and detail" onReset={() => detail.current?.resize(DEFAULT_DETAIL_SIZE)} />
            <ResizablePanel id="detail" panelRef={detail} defaultSize={savedPanelSize(DETAIL_KEY, DEFAULT_DETAIL_SIZE)} minSize={120}>
              <StepDetail
                key={selected.key}
                step={selected}
                onPrevious={selectedIndex > 0 ? () => pick(selectedIndex - 1) : undefined}
                onNext={selectedIndex < visible.length - 1 ? () => pick(selectedIndex + 1) : undefined}
              />
            </ResizablePanel>
          </>
        ) : tasks.length > 0 ? (
          <>
            <PanelResizeHandle axis="y" aria-label="Resize steps and tasks" disabled={!tasksOpen} onReset={() => taskPanel.current?.resize(DEFAULT_TASKS_SIZE)} />
            <ResizablePanel
              id="tasks"
              panelRef={taskPanel}
              defaultSize={tasksOpen ? savedPanelSize(TASKS_KEY, DEFAULT_TASKS_SIZE) : TASKS_HEADER_HEIGHT}
              minSize="5.5rem"
              collapsible
              collapsedSize={TASKS_HEADER_HEIGHT}
              onResize={() => {
                if (taskPanel.current) setTasksOpen(!taskPanel.current.isCollapsed())
              }}
            >
              <Tasks
                tasks={tasks}
                open={tasksOpen}
                onToggle={() => {
                  if (tasksOpen) taskPanel.current?.collapse()
                  else taskPanel.current?.resize(savedPanelSize(TASKS_KEY, DEFAULT_TASKS_SIZE))
                }}
              />
            </ResizablePanel>
          </>
        ) : null}
      </ResizablePanelGroup>
    </div>
  )
}

/** A turn's header icon: a message, or the icon of the PR event the agent answered. */
function TurnIcon({ turn }: { turn: ProgressTurn }) {
  const Icon = turn.hook ? hookLine(turn.hook).icon : MessageSquareIcon
  return <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
}

/** A step's one line: what it ran, read, edited or said. */
function stepLine(step: ProgressStep): { text: string; mono: boolean } {
  const { block } = step
  if (block.kind === 'assistant')
    return {
      text:
        block.text
          .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
          .split('\n')
          .find((l) => l.trim()) ?? 'Said',
      mono: false,
    }
  const kind = toolStep(block.name, block.status).kind
  if (kind === 'command' || kind === 'read' || kind === 'edit' || kind === 'search') return { text: block.summary, mono: true }
  // A plan's contents are the Tasks at the foot; its row only says it changed.
  if (kind === 'plan') return { text: toolStep(block.name, block.status).verb, mono: false }
  return { text: `${toolStep(block.name, block.status).verb} ${block.summary}`, mono: false }
}

/** A step's title in its detail: "Ran pnpm test", "Edited src/index.ts", "Said". */
function stepTitle(step: ProgressStep) {
  const { block } = step
  if (block.kind === 'assistant') return 'Said'
  const { kind, verb } = toolStep(block.name, block.status)
  return kind === 'plan' ? verb : `${verb} ${block.summary}`
}

/** A step's right-click menu: open its detail, then copy what it ran, read or said, and what it returned. */
function stepMenu(step: ProgressStep, onShow?: () => void): ContextMenuItem[] {
  const { block } = step
  const items: ContextMenuItem[] = onShow ? [{ label: 'Show details', onSelect: onShow }, 'separator'] : []
  if (block.kind === 'assistant') return [...items, { label: 'Copy message', onSelect: () => copyText(block.text) }]
  const kind = toolStep(block.name, block.status).kind
  const input = stepInputText(block)
  if (kind === 'command') items.push({ label: 'Copy command', onSelect: () => copyText(input ?? block.summary) })
  else if (kind === 'read' || kind === 'edit') {
    // The summary is cut at 200 characters; the tool's own input has the whole path (older events may lack it).
    const path = [block.input?.file_path, block.input?.path].find((p): p is string => typeof p === 'string' && !!p) ?? block.summary
    items.push({ label: 'Copy path', onSelect: () => copyText(path) })
  } else if (input) items.push({ label: 'Copy input', onSelect: () => copyText(input) })
  if (block.preview) items.push({ label: 'Copy output', onSelect: () => copyText(block.preview!) })
  return items
}

/**
 * One step: icon, its line, a status dot (brand when it ran, red when it failed, pulsing while it runs) and how long ago it ran.
 * Selected, it takes a fill and a brand mark on the hairline it hangs from; highlighted (one of the steps the thread pointed at), the
 * mark and the hover's lighter fill.
 */
/** Turns drawn when Progress opens (the newest), and how many more each step up adds. */
const STEPS_WINDOW = 40

/**
 * The turns Progress draws: the newest `STEPS_WINDOW`, more as the list is scrolled up, and always back to the selected step's turn (a
 * tool line in the thread can ask for any step). A long session has thousands of steps, and drawing them all made opening the tab
 * (and every update while it was open) slow. When earlier turns come in above, the list keeps its place.
 */
function useStepsWindow(shown: readonly ProgressTurn[], selectedTurn: string | undefined, scroller: RefObject<HTMLDivElement | null>) {
  const [limit, setLimit] = useState(STEPS_WINDOW)
  const selectedAt = selectedTurn ? shown.findIndex((t) => t.key === selectedTurn) : -1
  const fit = selectedAt >= 0 ? Math.max(limit, shown.length - selectedAt) : limit
  // Widened for a selected step: stays wide, so the rows above do not vanish once it is deselected.
  useEffect(() => {
    if (fit > limit) setLimit(fit)
  }, [fit, limit])
  const start = Math.max(0, shown.length - fit)
  const before = useRef<{ height: number; top: number } | null>(null)
  useLayoutEffect(() => {
    const el = scroller.current
    const was = before.current
    before.current = null
    if (el && was) el.scrollTop = was.top + (el.scrollHeight - was.height)
  }, [start, scroller])
  const showEarlier = useCallback(() => {
    const el = scroller.current
    if (el) before.current = { height: el.scrollHeight, top: el.scrollTop }
    setLimit((n) => n + STEPS_WINDOW)
  }, [scroller])
  return { start, drawn: start > 0 ? shown.slice(start) : shown, showEarlier }
}

/** The top of a list with earlier turns not drawn: they come in on their own as it nears the top. The button is there for the keyboard. */
function EarlierSteps({ root, start, onShow }: { root: RefObject<HTMLDivElement | null>; start: number; onShow: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  // Observed afresh after each step up: still in range once it came in, it asks for the next.
  useEffect(() => {
    const node = ref.current
    if (!node || !root.current) return
    const observer = new IntersectionObserver((seen) => seen.some((e) => e.isIntersecting) && onShow(), { root: root.current, rootMargin: '600px 0px 0px 0px' })
    observer.observe(node)
    return () => observer.disconnect()
  }, [root, start, onShow])
  return (
    <div ref={ref} className="px-(--details-text) py-1.5">
      <Button variant="ghost" size="sm" onClick={onShow} className="text-muted-foreground">
        Show earlier steps
      </Button>
    </div>
  )
}

/** One turn: its pinned prompt (a click folds its steps away) and its steps. Redrawn only when its turn, fold, selection or time changes. */
const TurnGroup = memo(function TurnGroup({
  turn,
  folded,
  now,
  selectedKey,
  highlighted,
  onFold,
  onSelect,
}: {
  turn: ProgressTurn
  folded: boolean
  now: number
  /** The selected step, when it is in this turn. */
  selectedKey: string | null
  highlighted: readonly string[]
  onFold: (key: string, fold: boolean) => void
  onSelect: (key: string) => void
}) {
  return (
    <div role="group" data-turn-key={turn.key} aria-label={turn.prompt ?? 'Steps'}>
      {/* Pinned while its steps scroll under it, so the message they answer stays in view. A click folds its steps away. */}
      <button
        type="button"
        aria-expanded={!folded}
        title={turn.prompt ?? undefined}
        onClick={() => onFold(turn.key, !folded)}
        onContextMenu={(e) =>
          openContextMenu(e, [
            { label: folded ? 'Expand' : 'Collapse', onSelect: () => onFold(turn.key, !folded) },
            ...(turn.prompt ? (['separator', { label: 'Copy message', onSelect: () => copyText(turn.prompt!) }] as const) : []),
          ])
        }
        className="group/turn sticky top-0 z-10 flex h-8 w-full items-center gap-2 bg-background px-(--details-text) pb-1 text-left text-sm text-foreground outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
      >
        <TurnIcon turn={turn} />
        <span className="min-w-0 flex-1 truncate">{turn.prompt ?? 'Without a message'}</span>
        {folded && <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{turn.steps.length === 1 ? '1 step' : `${turn.steps.length} steps`}</span>}
        <ChevronDownIcon
          aria-hidden
          className={`size-3.5 shrink-0 text-muted-foreground transition-[rotate,opacity] duration-150 motion-reduce:transition-none ${folded ? '-rotate-90' : 'opacity-0 group-hover/turn:opacity-100 group-focus-visible/turn:opacity-100'}`}
        />
      </button>
      {/* The steps hang off a hairline under the prompt's icon. */}
      {!folded && (
        <div className="ml-[calc(var(--details-text)+6.5px)] border-l">
          {turn.steps.map((step) => (
            <StepRow key={step.key} step={step} now={now} selected={step.key === selectedKey} highlighted={highlighted.includes(step.key)} onSelect={() => onSelect(step.key)} />
          ))}
        </div>
      )}
    </div>
  )
})

function StepRow({ step, now, selected, highlighted, onSelect }: { step: ProgressStep; now: number; selected: boolean; highlighted: boolean; onSelect: () => void }) {
  const kind = stepKind(step.block)
  const Icon = kind === 'message' ? MessageSquareTextIcon : TOOL_KIND_ICONS[kind]
  const status = stepStatus(step.block)
  const { text, mono } = stepLine(step)
  return (
    <div
      id={`step-${step.key}`}
      role="option"
      aria-selected={selected}
      data-step-key={step.key}
      onClick={onSelect}
      onContextMenu={(e) => openContextMenu(e, stepMenu(step, selected ? undefined : onSelect))}
      data-highlighted={highlighted || undefined}
      className={`relative flex h-6 w-full min-w-0 cursor-default items-center gap-2 pr-(--details-text) pl-3 text-left ${selected ? 'bg-foreground/[0.07] text-foreground' : highlighted ? 'bg-foreground/[0.04] text-foreground' : 'text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground'}`}
    >
      {(selected || highlighted) && <span aria-hidden className="absolute top-0 -left-px h-full w-0.5 bg-brand" />}
      <Icon aria-hidden className="size-3.5 shrink-0" />
      <span className={`min-w-0 flex-1 truncate ${mono ? 'font-mono text-xs' : 'text-sm'} ${status === 'failed' ? 'text-destructive' : ''}`} title={text}>
        {text}
      </span>
      {kind !== 'message' && (
        <span
          role="img"
          aria-label={status === 'failed' ? 'Failed' : status === 'running' ? 'Running' : 'Done'}
          className={`size-1.5 shrink-0 rounded-full ${status === 'failed' ? 'bg-destructive' : 'bg-brand'} ${status === 'running' ? 'animate-pulse motion-reduce:animate-none' : ''}`}
        />
      )}
      <span className="w-6 shrink-0 text-right text-xs text-muted-foreground tabular-nums">{ago(step.block.at, now)}</span>
    </div>
  )
}

/**
 * The selected step, in the lower panel: a bar with its title, the time it ran, and previous and next; under it, its input (an
 * edit's diff) and its output, each a labelled section with Copy, split by full hairlines like the bar above.
 */
function StepDetail({ step, onPrevious, onNext }: { step: ProgressStep; onPrevious?: () => void; onNext?: () => void }) {
  const time = step.block.at ? new Date(step.block.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }) : undefined
  return (
    <section aria-label="Step detail" className="flex h-full flex-col">
      <div className="flex h-10 shrink-0 items-center gap-2 border-b pr-(--details-edge) pl-(--details-text)">
        <h3 className="min-w-0 flex-1 truncate text-sm font-normal" title={stepTitle(step)}>
          {stepTitle(step)}
        </h3>
        {time && <span className="mr-1 text-xs text-muted-foreground tabular-nums">{time}</span>}
        {step.block.kind === 'tool' && toolStep(step.block.name, step.block.status).kind === 'agent' && (
          <BarButton label="Show the agent’s chat" onClick={() => requestAgent(step.key)}>
            <BotIcon />
          </BarButton>
        )}
        <BarButton label="Previous step" onClick={onPrevious}>
          <ChevronUpIcon />
        </BarButton>
        <BarButton label="Next step" onClick={onNext}>
          <ChevronDownIcon />
        </BarButton>
      </div>
      <div className="min-h-0 flex-1 divide-y overflow-y-auto">
        {step.block.kind === 'assistant' ? (
          <Part label="Message" copy={step.block.text}>
            <div className="px-(--details-text) pb-3 text-sm">
              <AgentMarkdown fileLinks>{step.block.text}</AgentMarkdown>
            </div>
          </Part>
        ) : (
          <ToolParts block={step.block} />
        )}
      </div>
    </section>
  )
}

function BarButton({ label, onClick, children }: { label: string; onClick?: () => void; children: ReactNode }) {
  return (
    <Tip label={label} side="top">
      <Button variant="ghost" size="icon-sm" className={BAR_BUTTON} aria-label={label} disabled={!onClick} onClick={onClick}>
        {children}
      </Button>
    </Tip>
  )
}

/** A tool step's input (an edit's diff instead) and its output, one section each. */
function ToolParts({ block }: { block: ProgressToolBlock }) {
  const edits = stepEdits(block)
  const input = stepInputText(block)
  const output = block.preview
  const running = block.status === 'running'
  return (
    <>
      {edits.length > 0 ? (
        <Part label="Diff" copy={edits.map((e) => e.after).join('\n')} plain>
          <EditDiffs edits={edits} />
        </Part>
      ) : (
        <Part label={block.name === 'Bash' ? 'Command' : 'Input'} copy={input}>
          {input ? <Pre>{input}</Pre> : <Note>{input === undefined ? 'This step ran before chats kept each tool’s input.' : 'This tool was called with no input.'}</Note>}
        </Part>
      )}
      <Part label="Output" copy={output}>
        {output ? (
          <Pre>{output}</Pre>
        ) : running ? (
          <div className="flex flex-col gap-2 px-(--details-text) pb-3">
            <output className="sr-only">Waiting for the tool</output>
            {[72, 56, 40].map((width) => (
              <Skeleton className="h-3 rounded-(--control-radius) motion-reduce:animate-none" key={width} style={{ width: `${width}%` }} />
            ))}
          </div>
        ) : (
          <Note>This tool returned nothing.</Note>
        )}
      </Part>
    </>
  )
}

const Pre = ({ children }: { children: string }) => <pre className="px-(--details-text) pb-3 font-mono text-xs leading-5 whitespace-pre-wrap [overflow-wrap:anywhere]">{children}</pre>
const Note = ({ children }: { children: string }) => <p className="px-(--details-text) pb-3 text-sm text-muted-foreground">{children}</p>

/**
 * A section of the detail: a 40px label row with Copy (its icon in line with the bar's buttons), then the content; sections are split
 * by full hairlines. A diff takes its own hairline under the label, since it paints its own fill.
 */
function Part({ label, copy, plain, children }: { label: string; copy?: string; plain?: boolean; children: ReactNode }) {
  return (
    <section aria-label={label}>
      <div className={`flex h-10 items-center pr-(--details-edge) pl-(--details-text) text-xs text-muted-foreground ${plain ? 'border-b' : ''}`}>
        <span className="flex-1">{label}</span>
        <CopyButton text={copy} />
      </div>
      {children}
    </section>
  )
}

/** The current plan at the foot of Progress, with its heading fixed while the list scrolls. */
function Tasks({ tasks, open, onToggle }: { tasks: readonly ProgressTask[]; open: boolean; onToggle: () => void }) {
  return (
    <section aria-label="To-dos" data-progress-tasks className="flex h-full flex-col bg-surface">
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="flex h-10 w-full shrink-0 items-center justify-between gap-2 px-(--details-text) text-left outline-none hover:bg-foreground/[0.03] focus-visible:bg-foreground/[0.04]"
      >
        <TodoLabel done={countCompletedTasks(tasks)} total={tasks.length} />
        <ChevronDownIcon aria-hidden className={`size-3.5 shrink-0 text-muted-foreground ${open ? '' : '-rotate-90'}`} />
      </button>
      {open && (
        <div
          role="region"
          aria-label="Task list"
          tabIndex={0}
          className="min-h-0 flex-1 overflow-y-auto px-(--details-text) pb-2 outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
        >
          <TodoList tasks={tasks} />
        </div>
      )}
    </section>
  )
}

/** An edit's diff, one per change in it (Pierre diffs, unified, no file header: the title already names the file). */
function EditDiffs({ edits }: { edits: StepEdit[] }) {
  const { resolvedTheme } = useTheme()
  const themeType = resolvedTheme === 'dark' ? 'dark' : 'light'
  return (
    <div className="divide-y">
      {edits.map((edit, i) => (
        <EditDiff key={i} path={edit.path} before={edit.before} after={edit.after} themeType={themeType} />
      ))}
    </div>
  )
}

/** Pierre re-parses and redraws a diff whenever its file or options objects change, so they keep their identity across renders. */
const EditDiff = memo(function EditDiff({ path, before, after, themeType }: { path: string; before: string; after: string; themeType: 'dark' | 'light' }) {
  const oldFile = useMemo(() => ({ name: path, contents: before }), [path, before])
  const newFile = useMemo(() => ({ name: path, contents: after }), [path, after])
  const options = useMemo(() => ({ diffStyle: 'unified' as const, disableFileHeader: true, overflow: 'wrap' as const, themeType }), [themeType])
  return (
    <MultiFileDiff
      oldFile={oldFile}
      newFile={newFile}
      data-selectable
      className="block [--diffs-bg:var(--background)] [--diffs-font-family:var(--font-mono)] [--diffs-font-size:12px] [--diffs-header-font-family:var(--font-sans)] [--diffs-line-height:20px]"
      options={options}
    />
  )
})

function CopyButton({ text }: { text: string | undefined }) {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timeout = window.setTimeout(() => setCopied(false), 1_200)
    return () => window.clearTimeout(timeout)
  }, [copied])
  return (
    <Tip label={copied ? 'Copied' : 'Copy'}>
      <Button
        variant="ghost"
        size="icon-sm"
        className={BAR_BUTTON}
        aria-label={copied ? 'Copied' : 'Copy'}
        disabled={!text}
        onClick={() => {
          if (!text) return
          navigator.clipboard
            .writeText(text)
            .then(() => setCopied(true))
            // Clipboard access can be unavailable in an insecure or restricted context.
            .catch(() => undefined)
        }}
      >
        {copied ? <CheckIcon /> : <CopyIcon />}
      </Button>
    </Tip>
  )
}
