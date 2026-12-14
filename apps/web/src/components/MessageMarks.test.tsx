import { describe, expect, it } from 'vite-plus/test'
import { renderToStaticMarkup } from 'react-dom/server'
import type { Block } from '@dorks/shared'
import { MessageScroller, MessageScrollerContent, MessageScrollerProvider, MessageScrollerViewport } from '@dorks/ui/message-scroller'
import { ChatMessages } from './ChatBlock'
import { OpenSession } from './Reference'

// Forwarding and reactions (docs/crew.md): quiet marks on the owner's own bubble, never a bubble of their own.
const render = (blocks: Block[]) =>
  renderToStaticMarkup(
    <MessageScrollerProvider>
      <MessageScroller>
        <MessageScrollerViewport>
          <MessageScrollerContent>
            <OpenSession.Provider value={() => {}}>
              <ChatMessages look="messages" blocks={blocks} />
            </OpenSession.Provider>
          </MessageScrollerContent>
        </MessageScrollerViewport>
      </MessageScroller>
    </MessageScrollerProvider>,
  )

const bubbles = (html: string) => html.match(/data-own-bubble/g)?.length ?? 0

describe("the owner's message in its dork's chat", () => {
  const html = render([
    {
      kind: 'user',
      id: 'u1',
      text: 'The Pay button runs off the screen on iPhone',
      at: 1,
      reaction: '👍',
      forwardedTo: [{ id: 'w1', title: 'Fix the invoices page' }],
    },
  ])
  it('wears the reaction as a chip on its bubble, not a new bubble', () => {
    expect(html).toContain('data-testid="reaction"')
    expect(html).toContain('aria-label="Reacted 👍"')
    expect(bubbles(html)).toBe(1)
  })
  it('says under it which worker it went to, as the worker chip', () => {
    expect(html).toContain('data-testid="forwarded-to"')
    expect(html).toContain('Forwarded to')
    // The chip ties its face to the first letter, so the title is split there.
    expect(html).toMatch(/data-kind="worker"[^>]*>[\s\S]*F<\/span>ix the invoices page/)
  })
  it('shows neither mark when the dork did neither', () => {
    const plain = render([{ kind: 'user', id: 'u2', text: 'Hi', at: 1 }])
    expect(plain).not.toContain('data-testid="reaction"')
    expect(plain).not.toContain('data-testid="forwarded-to"')
  })
})

describe("the owner's words in a worker's chat, forwarded by its dork", () => {
  const html = render([
    { kind: 'user', id: 'u3', text: 'The Pay button runs off the screen on iPhone', at: 1, forwarded: { by: { id: 'n1', title: 'Dove' }, note: 'Only the invoices page.' } },
    { kind: 'user', id: 'u3n', text: 'Only the invoices page.', at: 1, from: { id: 'n1', title: 'Dove' } },
  ])
  it("is the owner's own bubble, labelled with the dork that forwarded it", () => {
    expect(html).toContain('data-testid="forwarded-by"')
    expect(html).toContain('Forwarded by Dove')
    expect(bubbles(html)).toBe(1)
  })
  it("keeps the dork's note apart, as the dork's own message", () => {
    expect(html.indexOf('Only the invoices page.')).toBeGreaterThan(html.indexOf('The Pay button runs off'))
  })
})
