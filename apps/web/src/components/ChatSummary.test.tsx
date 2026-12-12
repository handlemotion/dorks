import { describe, expect, it } from 'vite-plus/test'
import { renderToStaticMarkup } from 'react-dom/server'
import type { Block } from '@dorks/shared'
import { chatStats, runStart } from '../lib/chatSummary'
import { ChatSummary } from './ChatSummary'

describe('ChatSummary', () => {
  it('shows the full line with zeros before the worker has reported anything', () => {
    const html = renderToStaticMarkup(<ChatSummary heading="Fix the login loop" stats={{ workedMs: 0 }} used={0} />)
    expect(html).toContain('0s')
    expect(html).toContain('0 tokens')
    expect(html).toContain('$0.00')
    expect(html).toContain('progressbar')
  })

  it('shows the time a worker a dork started has run, twenty minutes into its first turn', () => {
    const began = Date.now() - 20 * 60_000
    // What the transcript holds then: the dork's message and the agent's steps, and no finished turn to report time, tokens or cost.
    const blocks: Block[] = [
      { kind: 'user', id: 'u1', text: 'Tighten the new session prompt spacing', at: began, from: { id: 'dove', title: 'Dove' } },
      { kind: 'assistant', id: 'a1', text: 'Reading the code first.', streaming: false, at: began + 4_000 },
      // The dork steers it ten minutes in: the turn's clock keeps its start.
      { kind: 'user', id: 'u2', text: 'Keep the pills where they are', at: began + 10 * 60_000, from: { id: 'dove', title: 'Dove' } },
    ]
    const html = renderToStaticMarkup(<ChatSummary heading="New session prompt spacing" stats={chatStats(blocks)} used={0.26} since={runStart(blocks, began - 30_000)} />)
    expect(html).toMatch(/20m \ds</)
    expect(html).toContain('0 tokens')
    expect(html).toContain('$0.00')
    expect(html).toContain('progressbar')
    // The bridge has reported the turn's total so far: the line counts it before the turn ends.
    const live = { input: 2_800, output: 3_900, cacheRead: 720_000, cacheWrite: 24_000, costUsd: 0.36 }
    const counting = renderToStaticMarkup(<ChatSummary heading="New session prompt spacing" stats={chatStats(blocks, live)} used={0.26} since={runStart(blocks, began - 30_000)} />)
    expect(counting).toContain('751k tokens')
    expect(counting).toContain('$0.36')
    expect(counting).not.toContain('0 tokens')
  })

  it('puts the machine size in the same line, before the usage bar', () => {
    const html = renderToStaticMarkup(<ChatSummary heading="Grow" stats={{ workedMs: 12_000 }} used={0.3} machine={<span data-testid="machine-usage">Small 4 GB</span>} />)
    expect(html.match(/<p /g)).toHaveLength(1)
    expect(html.indexOf('Small 4 GB')).toBeLessThan(html.indexOf('progressbar'))
  })
})
