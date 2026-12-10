import { describe, expect, it, vi } from 'vite-plus/test'
import type { ReactElement, ReactNode } from 'react'
import { OpenTab } from './ChatDetails'
import { WORKERS_TAB, WorkerBar } from './CrewDetails'
import { closeTab, openTab, type OpenTabs } from './chat-details/useOpenTabs'

/** Every element in a rendered tree (function components are not called: their props are what the owner's clicks reach). */
function elements(node: ReactNode): ReactElement<Record<string, unknown>>[] {
  if (!node || typeof node !== 'object') return []
  if (Array.isArray(node)) return node.flatMap(elements)
  const el = node as ReactElement<Record<string, unknown>>
  return [el, ...elements(el.props?.children as ReactNode)]
}

const worker = { id: 'w1', title: 'Wire the billing API', state: 'idle', needsAttention: false, archived: false } as const

function bar() {
  const calls = { back: vi.fn(), full: vi.fn(), stop: vi.fn(), archive: vi.fn() }
  const tree = WorkerBar({ worker, onBack: calls.back, onOpenFull: calls.full, onStop: calls.stop, onArchive: calls.archive })
  const action = (label: string) => elements(tree).find((e) => e.props.label === label)
  return { calls, action }
}

type Key = 'details' | 'sessions' | 'artifacts' | `session:${string}`
const tabs = (selected: Key, keys: Key[] = ['details', 'sessions', 'session:w1', 'artifacts']): OpenTabs<Key> => ({ keys, selected })

describe("a worker's tab in the Workers tab", () => {
  it('has a bar whose last button goes back to Workers, not a close button', () => {
    const { action } = bar()
    expect(action('Back to workers')).toBeDefined()
    expect(action('Close tab')).toBeUndefined()
  })

  it("the bar's button goes back and nothing else", () => {
    const { calls, action } = bar()
    ;(action('Back to workers')!.props.onClick as () => void)()
    expect(calls.back).toHaveBeenCalledTimes(1)
    expect(calls.full).not.toHaveBeenCalled()
    expect(calls.archive).not.toHaveBeenCalled()
  })

  it("the tab's own X is what closes the tab", () => {
    const onClose = vi.fn()
    const tree = OpenTab({ value: 'session:w1', icon: null, title: 'Wire the billing API', onClose, children: 'Wire' })
    const x = elements(tree).find((e) => e.props['aria-label'] === 'Close Wire the billing API')
    expect(x).toBeDefined()
    ;(x!.props.onClick as () => void)()
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it("going back selects Workers and keeps the worker's tab open", () => {
    const next = openTab(tabs('session:w1'), WORKERS_TAB)
    expect(next.selected).toBe('sessions')
    expect(next.keys).toEqual(['details', 'sessions', 'session:w1', 'artifacts'])
  })

  it('going back opens Workers again when its tab was closed', () => {
    const next = openTab(tabs('session:w1', ['details', 'session:w1']), WORKERS_TAB)
    expect(next.selected).toBe('sessions')
    expect(next.keys).toEqual(['details', 'session:w1', 'sessions'])
  })

  it("closing the worker's tab selects its neighbour and leaves Workers open", () => {
    const next = closeTab(tabs('session:w1'), 'session:w1', () => 'details')
    expect(next.keys).toEqual(['details', 'sessions', 'artifacts'])
    expect(next.selected).toBe('artifacts')
  })

  it('opening a worker that has a tab focuses it, without a second tab', () => {
    const next = openTab(tabs('sessions'), 'session:w1')
    expect(next.selected).toBe('session:w1')
    expect(next.keys.filter((k) => k === 'session:w1')).toHaveLength(1)
  })

  it('opening a worker without a tab adds one and focuses it', () => {
    const next = openTab(tabs('sessions', ['details', 'sessions']), 'session:w2')
    expect(next.selected).toBe('session:w2')
    expect(next.keys).toEqual(['details', 'sessions', 'session:w2'])
  })
})
