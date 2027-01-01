import { describe, expect, it } from 'vite-plus/test'
import { describeDork } from './AgentStatus'
import { machineBar } from '../lib/machineBar'
import { growSizes, largestSize } from './builds/format'
import { sessionGroup } from './SessionGroups'
import { dorkIconState } from './DorkIcon'

const grow = { direction: 'grow', to: 'default' } as const
const shrink = { direction: 'shrink', to: 'small' } as const

describe('describeDork while a box changes size', () => {
  it('says growing and shrinking in one quiet, moving line', () => {
    expect(describeDork('Dork', 'working', 'live', null, undefined, grow)).toEqual({ label: 'Growing this machine to 8 GB…', moving: true })
    expect(describeDork('Dork', 'working', 'live', null, undefined, shrink)).toEqual({ label: 'Shrinking this machine to 4 GB…', moving: true })
  })

  it('wins over the idle, working and waking lines, and is never a failure', () => {
    for (const state of ['idle', 'working', 'waking', 'sleeping'] as const) {
      const line = describeDork('Dork', state, 'live', null, undefined, grow)
      expect(line.label).toBe('Growing this machine to 8 GB…')
      expect(line.failed).toBeUndefined()
    }
  })

  it('leaves the usual lines alone without a resize', () => {
    expect(describeDork('Dork', 'working', 'live', null, undefined, null).label).toBe('Dork is working')
    expect(describeDork('Dork', 'idle', 'live', null).label).toBe('Dork is waiting for your next message')
  })

  it('treats a resizing worker as busy and moving', () => {
    expect(sessionGroup({ state: 'idle', resizing: { direction: 'grow', from: 'small', to: 'default', since: 1 } })).toBe('progress')
    expect(dorkIconState('idle', { resizing: true })).toBe('working')
    expect(dorkIconState('error', { resizing: true })).toBe('error')
  })
})

describe('Largest Size choices', () => {
  it('lists only the sizes above the build, with their memory', () => {
    expect(growSizes('small').map((s) => s.label)).toEqual(['Default · 8 GB', 'Large · 16 GB', 'Extra large · 32 GB'])
    expect(growSizes('default').map((s) => s.label)).toEqual(['Large · 16 GB', 'Extra large · 32 GB'])
    expect(growSizes('large').map((s) => s.label)).toEqual(['Extra large · 32 GB'])
    expect(growSizes('xlarge')).toEqual([])
  })

  it('defaults to one size up, and ignores a pick that is no longer above the build', () => {
    expect(largestSize({ machineType: 'small', maxMachineType: null })).toBe('default')
    expect(largestSize({ machineType: 'small', maxMachineType: 'xlarge' })).toBe('xlarge')
    expect(largestSize({ machineType: 'large', maxMachineType: 'default' })).toBe('xlarge')
  })
})

describe('the composer footer', () => {
  it('shows the size beside the build name, and where it grew from', () => {
    expect(machineBar('Base machine', { size: 'default', base: 'small' })).toEqual({ text: 'Base machine · 8 GB', title: 'Running on 8 GB (grown from 4 GB)' })
    expect(machineBar('web', { size: 'default', base: 'default' })).toEqual({ text: 'web · 8 GB', title: 'Running on 8 GB' })
    expect(machineBar('web', { size: 'large' })).toEqual({ text: 'web · 16 GB', title: 'Running on 16 GB' })
  })

  it('shows nothing extra without a size', () => {
    expect(machineBar('Base machine', null)).toEqual({ text: 'Base machine', title: undefined })
  })
})

describe('describeDork with active durable waits', () => {
  it('shows what a sleeping or idle worker is waiting on instead of reading as sleeping', () => {
    const buildWait = [{ id: 'w1', kind: 'simulator_build' as const, label: 'iOS build xcb_91a4f2', createdAt: 1 }]
    expect(describeDork('Dork', 'sleeping', 'live', null, undefined, null, buildWait)).toEqual({ label: 'Waiting for iOS build xcb_91a4f2' })
    expect(describeDork('Dork', 'idle', 'live', null, undefined, null, buildWait)).toEqual({ label: 'Waiting for iOS build xcb_91a4f2' })
    expect(describeDork('Dork', 'idle', 'live', 'stopped', undefined, null, buildWait)).toEqual({ label: 'Dork stopped' })
    expect(describeDork('Dork', 'working', 'live', null, undefined, null, buildWait)).toEqual({ label: 'Dork is working', moving: true })
  })

  it('summarizes multiple waits cleanly', () => {
    const two = [
      { id: 'w1', kind: 'timer' as const, label: 'deploy check', dueAt: Date.now() + 300_000, createdAt: 1 },
      { id: 'w2', kind: 'github_run' as const, label: 'GitHub Actions run #5 (acme/app)', createdAt: 2 },
    ]
    expect(describeDork('Dork', 'sleeping', 'live', null, undefined, null, two)).toEqual({ label: 'Waiting on 2 items' })
  })
})
