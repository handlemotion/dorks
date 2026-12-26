import { describe, expect, it } from 'vite-plus/test'
import { renderToStaticMarkup } from 'react-dom/server'
import type { Block, ShipView } from '@dorks/shared'
import { MessageScroller, MessageScrollerContent, MessageScrollerProvider, MessageScrollerViewport } from '@dorks/ui/message-scroller'
import { ChatMessages } from './ChatBlock'

const render = (blocks: Block[], opts: { working?: boolean; look?: 'transcript' | 'messages' } = {}) =>
  renderToStaticMarkup(
    <MessageScrollerProvider>
      <MessageScroller>
        <MessageScrollerViewport>
          <MessageScrollerContent>
            <ChatMessages blocks={blocks} working={opts.working} look={opts.look} />
          </MessageScrollerContent>
        </MessageScrollerViewport>
      </MessageScroller>
    </MessageScrollerProvider>,
  )

const shipView = (num = 1194): ShipView => ({
  id: 1,
  repo: 'acme/app',
  number: num,
  url: `https://github.com/acme/app/pull/${num}`,
  baseRef: 'main',
  sha: 'abcdef1234567890',
  status: 'watching',
  startedAt: 10_000,
  stages: [{ id: 'ci', kind: 'workflow', name: 'Cloud: sync secrets', state: 'running', startedAt: 10_000 }],
})

const shipBlock = (id = 's1', num = 1194): Block => ({ kind: 'ship', id, ship: shipView(num), at: 10_000 })
const wakeBlock = (id = 'w1'): Block => ({
  kind: 'notice',
  id,
  level: 'info',
  text: '## acme/app#1194: Auto-sync\n- closed: Merged into main',
  hook: { type: 'notify', kinds: ['closed'], prs: [{ repo: 'acme/app', number: 1194 }], text: '## acme/app#1194: Auto-sync\n- closed: Merged into main' },
  at: 11_000,
})

describe('ChatMessages turn splitting, interrupted toolbars, and shipping card placement', () => {
  it('renders wake-up trigger hollow right-aligned and holds shipping card until the wake-up turn finishes', () => {
    const runningBlocks: Block[] = [
      { kind: 'user', id: 'u1', text: 'Set up secret sync', at: 1_000 },
      { kind: 'tool', id: 'tool1', name: 'Bash', summary: 'gh pr create', status: 'ok', at: 2_000 },
      { kind: 'assistant', id: 'a1', text: 'Opened #1194 to sync secrets.', streaming: false, final: true, at: 5_000 },
      { kind: 'turn', id: 't1', outcome: 'done', finalId: 'a1', durationMs: 4_000, at: 5_000 },
      shipBlock('s1', 1194),
      wakeBlock('w1'),
      { kind: 'tool', id: 'tool2', name: 'Bash', summary: 'gh run list', status: 'ok', at: 12_000 },
      { kind: 'assistant', id: 'a2', text: '#1194 merged; watching sync run.', streaming: true, at: 13_000 },
    ]
    const liveHtml = render(runningBlocks, { working: true })
    expect(liveHtml).toContain('data-testid="wake-event"')
    expect(liveHtml).toContain('#1194 was merged')
    expect(liveHtml).toContain('bg-transparent')
    // While the wake-up turn is still running, the shipping card does not render above live work.
    expect(liveHtml).not.toContain('data-testid="ship"')

    const finishedBlocks: Block[] = [
      ...runningBlocks.slice(0, -1),
      { kind: 'assistant', id: 'a2', text: '#1194 merged; sync finished.', streaming: false, final: true, at: 18_000 },
      { kind: 'turn', id: 't2', outcome: 'done', finalId: 'a2', durationMs: 7_000, at: 18_000 },
    ]
    const doneHtml = render(finishedBlocks)
    expect(doneHtml).toContain('data-testid="ship"')
    const lastToolbar = doneHtml.lastIndexOf('data-testid="message-actions"')
    const shipPos = doneHtml.indexOf('data-testid="ship"')
    expect(lastToolbar).toBeGreaterThan(-1)
    expect(shipPos).toBeGreaterThan(lastToolbar)
  })

  it('places a shipping card after the last final response toolbar when no wake-up turn follows', () => {
    const blocks: Block[] = [
      { kind: 'user', id: 'u1', text: 'Merge it', at: 1_000 },
      { kind: 'assistant', id: 'a1', text: 'Merged #1194.', streaming: false, final: true, at: 5_000 },
      { kind: 'turn', id: 't1', outcome: 'done', finalId: 'a1', durationMs: 4_000, at: 5_000 },
      shipBlock('s1', 1194),
    ]
    const html = render(blocks)
    const toolbar = html.indexOf('data-testid="message-actions"')
    const shipPos = html.indexOf('data-testid="ship"')
    expect(toolbar).toBeGreaterThan(-1)
    expect(shipPos).toBeGreaterThan(toolbar)
  })

  it('shows the action toolbar at the bottom of an interrupted or steered response', () => {
    const blocks: Block[] = [
      { kind: 'user', id: 'u1', text: 'Fix chat header and model picker', at: 1_000 },
      { kind: 'tool', id: 'tool1', name: 'Read', summary: 'ChatHeader.tsx', status: 'ok', at: 2_000 },
      { kind: 'assistant', id: 'a1', text: 'Got it — I will inspect the iOS app now.', streaming: true, at: 3_000 },
      { kind: 'user', id: 'u2', text: 'Nvm on removing the top header chat title', at: 4_000 },
    ]
    const html = render(blocks, { working: true })
    const textPos = html.indexOf('Got it — I will inspect the iOS app now.')
    const toolbarPos = html.indexOf('data-testid="message-actions"')
    const nextUserPos = html.indexOf('Nvm on removing the top header chat title')
    expect(textPos).toBeGreaterThan(-1)
    expect(toolbarPos).toBeGreaterThan(textPos)
    expect(nextUserPos).toBeGreaterThan(toolbarPos)
  })

  it('shows one toolbar for a response whose turn was cut and went on', () => {
    const html = render([
      { kind: 'user', id: 'u1', text: 'Clean this up', at: 1_000 },
      { kind: 'tool', id: 'tool1', name: 'Bash', summary: 'git log', status: 'ok', at: 2_000 },
      { kind: 'assistant', id: 'a1', text: 'Checking first.', streaming: false, final: true, at: 3_000 },
      { kind: 'turn', id: 't1', outcome: 'done', finalId: 'a1', durationMs: 2_000, at: 3_000 },
      { kind: 'assistant', id: 'a2', text: 'Grouping works.', streaming: false, at: 4_000 },
      { kind: 'user', id: 'u2', text: 'One more thing', at: 5_000 },
    ])
    expect(html.match(/data-testid="message-actions"/g)).toHaveLength(1)
    expect(html.indexOf('data-testid="message-actions"')).toBeGreaterThan(html.indexOf('Grouping works.'))
  })

  it('keeps events out of a running turn, and splits on one only once the turn ended and the agent went on', () => {
    const running = render(
      [
        { kind: 'user', id: 'u1', text: 'Fix it', at: 1_000 },
        { kind: 'tool', id: 'tool1', name: 'Bash', summary: 'pnpm test', status: 'ok', at: 2_000 },
        { kind: 'notice', id: 'n1', level: 'info', text: 'The agent restarted and went on' },
        wakeBlock('w1'),
        { kind: 'tool', id: 'tool2', name: 'Bash', summary: 'pnpm lint', status: 'ok', at: 12_000 },
      ],
      { working: true },
    )
    expect(running).not.toContain('data-testid="wake-event"')
    expect(running).not.toContain('The agent restarted and went on')

    const after = render([
      { kind: 'user', id: 'u1', text: 'Fix it', at: 1_000 },
      { kind: 'assistant', id: 'a1', text: 'Fixed.', streaming: false, final: true, at: 5_000 },
      { kind: 'turn', id: 't1', outcome: 'done', finalId: 'a1', durationMs: 4_000, at: 5_000 },
      wakeBlock('w1'),
      { kind: 'assistant', id: 'a2', text: 'Checking the deploy.', streaming: false, final: true, at: 12_000 },
      { kind: 'turn', id: 't2', outcome: 'done', finalId: 'a2', durationMs: 1_000, at: 12_000 },
    ])
    expect(after).toMatch(/Fixed\.[\s\S]*data-testid="wake-event"[\s\S]*Checking the deploy\./)
  })

  it('shows the action toolbar on a stopped turn response', () => {
    const blocks: Block[] = [
      { kind: 'user', id: 'u1', text: 'Check logs', at: 1_000 },
      { kind: 'tool', id: 'tool1', name: 'Bash', summary: 'tail logs', status: 'error', at: 2_000 },
      { kind: 'assistant', id: 'a1', text: 'Checking the server logs now.', streaming: false, at: 3_000 },
      { kind: 'turn', id: 't1', outcome: 'stopped', durationMs: 2_000, at: 3_500 },
    ]
    const html = render(blocks)
    expect(html).toContain('data-testid="message-actions"')
  })
})
