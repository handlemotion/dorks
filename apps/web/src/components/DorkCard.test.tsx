import { describe, expect, it } from 'vite-plus/test'
import { renderToStaticMarkup } from 'react-dom/server'
import { CARD_TOOL, type Block } from '@dorks/shared'
import { MessageScroller, MessageScrollerContent, MessageScrollerProvider, MessageScrollerViewport } from '@dorks/ui/message-scroller'
import { ChatMessages } from './ChatBlock'

const card = {
  title: 'Watch the nightly runs',
  text: 'I can check the next three nightly runs and only message you if one fails.',
  actions: [
    { label: 'Set it up', reply: 'Yes, watch them' },
    { label: 'Not now', reply: 'Not now' },
  ],
}

/** A dork's turn: an ack, the card_show call (work), then its final answer, and whatever the owner said next. */
const turn = (next?: string): Block[] => [
  { kind: 'user', id: 'u0', text: 'Is the nightly job green?', at: 1 },
  { kind: 'assistant', id: 'a0', text: 'Checking.', streaming: false, at: 2 },
  { kind: 'tool', id: 'k0', name: CARD_TOOL, summary: '', status: 'ok', input: card, at: 3 },
  { kind: 'assistant', id: 'a1', text: 'Green again.', streaming: false, final: true, at: 4 },
  { kind: 'turn', id: 't0', outcome: 'done', finalId: 'a1', durationMs: 3, at: 5 },
  ...(next ? [{ kind: 'user', id: 'u1', text: next, at: 6 } as Block] : []),
]

const render = (blocks: Block[], look: 'transcript' | 'messages') =>
  renderToStaticMarkup(
    <MessageScrollerProvider>
      <MessageScroller>
        <MessageScrollerViewport>
          <MessageScrollerContent>
            <ChatMessages look={look} blocks={blocks} onCardReply={async () => {}} />
          </MessageScrollerContent>
        </MessageScrollerViewport>
      </MessageScroller>
    </MessageScrollerProvider>,
  )

describe('a dork card', () => {
  it('is a tappable card in the transcript look (a dork on a phone), not a tool line, while the work is folded', () => {
    const html = render(turn(), 'transcript')
    expect(html).toContain('data-testid="dork-card"')
    expect(html).toContain('data-status="open"')
    expect(html).toContain('Set it up')
    expect(html).not.toMatch(/card show/i)
  })

  it('is a card in the messages look too', () => {
    expect(render(turn(), 'messages')).toContain('data-testid="dork-card"')
  })

  it("marks the action the owner's next message took and closes, in either look", () => {
    for (const look of ['transcript', 'messages'] as const) {
      const html = render(turn('Yes, watch them'), look)
      expect(html).toContain('data-status="closed"')
      expect(html).toMatch(/aria-pressed="true"[^>]*>(<svg[\s\S]*?<\/svg>)?<span[^>]*>Set it up/)
    }
  })

  it('draws nothing for a call the bridge refused', () => {
    const refused = turn().map((b) => (b.kind === 'tool' ? { ...b, status: 'error' as const } : b))
    expect(render(refused, 'transcript')).not.toContain('data-testid="dork-card"')
  })
})
