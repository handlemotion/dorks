import { describe, expect, it } from 'vite-plus/test'
import { renderToStaticMarkup } from 'react-dom/server'
import type { Block } from '@dorks/shared'
import { MessageScroller, MessageScrollerContent, MessageScrollerProvider, MessageScrollerViewport } from '@dorks/ui/message-scroller'
import { ChatMessages } from './ChatBlock'

const render = (blocks: Block[]) =>
  renderToStaticMarkup(
    <MessageScrollerProvider>
      <MessageScroller>
        <MessageScrollerViewport>
          <MessageScrollerContent>
            <ChatMessages look="messages" blocks={blocks} />
          </MessageScrollerContent>
        </MessageScrollerViewport>
      </MessageScroller>
    </MessageScrollerProvider>,
  )

const peer = { id: 'w1', title: 'Add the invoices table' }
const thread: Block[] = [
  { kind: 'user', id: 'u0', text: 'Ship invoices', at: 1 },
  { kind: 'assistant', id: 'a0', text: 'I put [Add the invoices table](dorks-worker:w1) on it.', streaming: false, final: true, at: 2 },
  { kind: 'crew', id: 'c1', direction: 'out', peer, note: false, text: 'Add the invoices table and open a PR.', at: 3 },
  { kind: 'crew', id: 'c2', direction: 'in', peer, note: false, text: 'Its turn ended: done. PR: https://github.com/acme/demo/pull/7\nFinal answer:\nThe table and its migration are in #7.', at: 4 },
  { kind: 'turn', id: 't0', outcome: 'done', finalId: 'a0', durationMs: 3, at: 5 },
]

describe("a worker's report in its dork's thread", () => {
  const html = render(thread)
  it('is one folded line, "Report from <worker>", like a note: never a card', () => {
    expect(html).toContain('data-testid="worker-report"')
    expect(html).toContain('data-crew="report"')
    expect(html).toContain('Report from Add the invoices table')
    expect(html).not.toContain('worker-card')
    expect(html.match(/data-testid="worker-report"/g)).toHaveLength(1) // the work handed out draws nothing
  })
  it('holds the report itself, without the line that says how the turn ended', () => {
    expect(html).not.toContain('Its turn ended')
  })
})
