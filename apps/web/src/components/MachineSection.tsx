import { useMachine } from '@dorks/client/react'
import type { DorkMachine } from '@dorks/client'
import { MACHINE_MEMORY_GB } from '@dorks/shared'
import { dollars } from '../lib/chatSummary'
import { sizeOf } from './builds/format'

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

/** A worker's machine under its usage line: quiet text, nothing when the server answers nothing. */
export function MachineSection({ dorkId }: { dorkId: string }) {
  const lines = machineLines(useMachine(dorkId))
  if (lines.sizes.length === 0 && !lines.resizes) return null
  return (
    <section aria-label="Machine" data-testid="machine-usage" className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 pb-2 text-[13px] text-muted-foreground tabular-nums">
      <span className="font-medium text-foreground">Machine</span>
      {[...lines.sizes, ...(lines.resizes ? [lines.resizes] : [])].map((line) => (
        <span key={line} className="flex items-center gap-2">
          <span aria-hidden className="text-muted-foreground/60">
            ·
          </span>
          {line}
        </span>
      ))}
    </section>
  )
}
