import { useMachine } from '@dorks/client/react'
import type { DorkMachine } from '@dorks/client'
import { MACHINE_MEMORY_GB } from '@dorks/shared'
import { dollars } from '../lib/chatSummary'
import { sizeOf } from './builds/format'
import { Dot } from './ChatSummary'

/** What the in-box watcher or the bridge named as the reason, in plain words. */
const REASONS: Record<string, string> = { low_memory: 'low memory', memory_pressure: 'memory pressure', oom_kill: 'out of memory', heavy_step: 'a heavy step' }
const reasonWords = (reason: string) => REASONS[reason] ?? reason.replace(/_/g, ' ')

/** "40s", "41 min", "1h 5m": how long a box ran on one size. */
export function sizeTime(seconds: number): string {
  if (seconds < 60) return `${Math.round(seconds)}s`
  const m = Math.round(seconds / 60)
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)}h ${m % 60}m`
}

/** The lines of the Machine section: time and cost on each size, then the resizes with the last one's reason. Empty when there is nothing to say. */
export function machineLines(machine: DorkMachine | undefined): { sizes: string[]; resizes?: string } {
  if (!machine) return { sizes: [] }
  const sizes = machine.usage.map((u) => `${sizeOf(u.size).short.split(' · ')[0]} (${MACHINE_MEMORY_GB[u.size]} GB) ${sizeTime(u.seconds)}, ${dollars(u.dollars)}`)
  const last = machine.resizes[0]
  if (!last) return { sizes }
  const count = machine.resizes.length
  const took = last.ms === undefined ? '' : `, took ${(last.ms / 1000).toFixed(1)}s`
  return { sizes, resizes: `${count} ${count === 1 ? 'resize' : 'resizes'}, last ${last.direction === 'grow' ? 'grew' : 'shrank'} for ${reasonWords(last.reason)}${took}` }
}

/** "Small 4 GB": the size a box is on, short, for the summary line. */
export const sizeShort = (size: DorkMachine['size']) => (size ? `${sizeOf(size).short.split(' · ')[0]} ${MACHINE_MEMORY_GB[size]} GB` : undefined)

/**
 * The machine segment of a worker's summary line: the size its box is on, with the time and cost on each size and its resizes in the
 * tooltip. A Mac worker reads "Mac VM" and a local one "This Mac"; nothing when there is no size to name.
 */
export function MachineSegment({ dorkId, location, resizing }: { dorkId: string; location?: string; resizing?: { direction: string; to: DorkMachine['size'] } | null }) {
  const machine = useMachine(dorkId)
  if (location === 'mac') return <Segment>Mac VM</Segment>
  if (location === 'local') return <Segment>This Mac</Segment>
  const target = resizing ? sizeShort(resizing.to) : undefined
  const label = target ? `${resizing!.direction === 'grow' ? 'Growing' : 'Shrinking'} to ${target.split(' ').slice(-2).join(' ')}…` : sizeShort(machine?.size ?? machine?.usage.at(-1)?.size ?? null)
  if (!label) return null
  const lines = machineLines(machine)
  const detail = [...lines.sizes, ...(lines.resizes ? [lines.resizes] : [])].join('\n')
  return (
    <Segment>
      <span data-testid="machine-usage" title={detail || undefined} aria-label={detail ? `Machine: ${label}. ${detail.replace(/\n/g, '. ')}` : `Machine: ${label}`} className="cursor-default">
        {label}
      </span>
    </Segment>
  )
}

const Segment = ({ children }: { children: React.ReactNode }) => (
  <span className="flex items-center gap-2">
    <Dot />
    {children}
  </span>
)
