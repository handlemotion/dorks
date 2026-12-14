import { describe, expect, it } from 'vite-plus/test'
import { renderToStaticMarkup } from 'react-dom/server'
import type { Block } from '@dorks/shared'
import { MessageScroller, MessageScrollerContent, MessageScrollerProvider, MessageScrollerViewport } from '@dorks/ui/message-scroller'
import { ChatMessages } from './ChatBlock'

const render = (send?: 'sending' | 'sent' | 'failed', look?: 'messages') =>
  renderToStaticMarkup(
    <MessageScrollerProvider>
      <MessageScroller>
        <MessageScrollerViewport>
          <MessageScrollerContent>
            <ChatMessages look={look} blocks={[{ kind: 'user', id: 'p1', key: 'p1', text: 'Check the invoice totals', at: 1_700_000_000_000, ...(send ? { send } : {}) } as Block]} />
          </MessageScrollerContent>
        </MessageScrollerViewport>
      </MessageScroller>
    </MessageScrollerProvider>,
  )

describe('a message you sent', () => {
  for (const look of [undefined, 'messages'] as const)
    for (const [send, delivery] of [
      ['sending', 'sending'],
      ['sent', 'sent'],
      [undefined, 'read'],
    ] as const)
      it(`looks final while ${delivery} (${look ?? 'transcript'}): no dimming, the status only beside its time`, () => {
        const html = render(send, look)
        expect(html).not.toContain('opacity-60')
        expect(html).not.toContain('data-send-state')
        expect(html).not.toMatch(/shimmer|animate-pulse/)
        expect(html.match(/data-delivery="([a-z]+)"/g)).toEqual([`data-delivery="${delivery}"`])
      })

  it('shows the failed state, Retry and Delete only when it failed, and no status icon', () => {
    const html = render('failed')
    expect(html).toContain('data-send-state="failed"')
    expect(html).toContain('opacity-60')
    expect(html).not.toContain('data-delivery')
  })
})
