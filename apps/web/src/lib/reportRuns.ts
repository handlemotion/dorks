// A run of worker reports in a dork's thread (docs/modes.md, "Dorks"): consecutive reports and notes from its workers with nothing
// shown between them read as one folded line, which opens to each. The run ends at the next thing the thread shows: a message from the
// dork or the user, a card. The dork's unseen work between two reports (tool calls, held narration) does not end it.

/** What the run needs of a report: whose it is, and whether it is a note the worker sent or its turn's final answer. */
export type RunReport = { id: string; peer: { id: string; title: string }; note: boolean }

export type ThreadPart<R, T> = { kind: 'run'; id: string; reports: R[] } | { kind: 'item'; item: T }

/**
 * A turn's blocks as what the thread draws, in order: each run of reports as one part, each other shown block as its item. `report`
 * picks the blocks that are a worker's report or note; `item` draws any other block, or returns `undefined` (or nothing to draw: an
 * empty list) for one the thread does not show.
 */
export function reportRuns<B, R extends RunReport, T>(blocks: readonly B[], report: (block: B) => R | undefined, item: (block: B) => T | undefined): ThreadPart<R, T>[] {
  const parts: ThreadPart<R, T>[] = []
  let run: R[] | undefined
  for (const block of blocks) {
    const r = report(block)
    if (r) {
      if (run) run.push(r)
      else parts.push({ kind: 'run', id: r.id, reports: (run = [r]) })
      continue
    }
    const drawn = item(block)
    if (drawn === undefined || drawn === null || (Array.isArray(drawn) && !drawn.length)) continue
    parts.push({ kind: 'item', item: drawn })
    run = undefined
  }
  return parts
}

/** A worker's title short enough to sit beside another in one line: cut at a word, with an ellipsis. */
export function shortTitle(title: string, max = 18): string {
  const t = title.trim()
  if (t.length <= max) return t
  const cut = t.slice(0, max)
  const word = cut.lastIndexOf(' ')
  return `${(word > max / 2 ? cut.slice(0, word) : cut).replace(/[\s.,:;#-]+$/, '')}…`
}

export type RunSummary<R> = {
  /** The run's workers in the order each first reported, with their reports oldest first. */
  workers: { id: string; title: string; reports: R[] }[]
  /** "5 reports from Fix E2E failure… and Hide Pages module". */
  label: string
  /** How many of the run's workers wait on the owner. */
  needs: number
  /** "1 needs you", when any does. */
  needsLabel?: string
}

/** What a run's folded line says. `asking`: the ids of the workers that wait on the owner (an open question). */
export function runSummary<R extends RunReport>(reports: readonly R[], asking: ReadonlySet<string> = new Set()): RunSummary<R> {
  const workers: RunSummary<R>['workers'] = []
  for (const r of reports) {
    const worker = workers.find((w) => w.id === r.peer.id)
    if (worker) {
      worker.reports.push(r)
      worker.title = r.peer.title // its newest title, if it was renamed
    } else workers.push({ id: r.peer.id, title: r.peer.title, reports: [r] })
  }
  const notes = reports.filter((r) => r.note).length
  const what = notes === 0 ? 'reports' : notes === reports.length ? 'notes' : 'reports and notes'
  const names = workers.map((w) => shortTitle(w.title))
  const from = names.length <= 1 ? (workers[0]?.title.trim() ?? '') : names.length === 2 ? `${names[0]} and ${names[1]}` : `${names[0]}, ${names[1]} and ${names.length - 2} more`
  const needs = workers.filter((w) => asking.has(w.id)).length
  return { workers, label: `${reports.length} ${what} from ${from}`, needs, needsLabel: needs ? `${needs} ${needs === 1 ? 'needs' : 'need'} you` : undefined }
}
