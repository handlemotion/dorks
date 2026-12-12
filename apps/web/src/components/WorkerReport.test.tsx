import { describe, expect, it } from 'vite-plus/test'
import { renderToStaticMarkup } from 'react-dom/server'
import type { Block } from '@dorks/shared'
import { MessageScroller, MessageScrollerContent, MessageScrollerProvider, MessageScrollerViewport } from '@dorks/ui/message-scroller'
import { ChatMessages, PeerKinds } from './ChatBlock'

const render = (blocks: Block[]) =>
  renderToStaticMarkup(
    <MessageScrollerProvider>
      <MessageScroller>
        <MessageScrollerViewport>
          <MessageScrollerContent>
            <PeerKinds.Provider value={{ w1: 'worker', w2: 'worker', api: 'dork' }}>
              <ChatMessages look="messages" blocks={blocks} />
            </PeerKinds.Provider>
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

describe('a run of reports with nothing between them', () => {
  const other = { id: 'w2', title: 'Hide Pages module' }
  const crew = (id: string, from = peer, note = false, at = 10): Block => ({ kind: 'crew', id, direction: 'in', peer: from, note, text: `Its turn ended: done\nFinal answer:\nText of ${id}.`, at })
  const count = (html: string, testid: string) => html.match(new RegExp(`data-testid="${testid}"`, 'g'))?.length ?? 0

  it('is one folded line that names the workers and holds each report', () => {
    const html = render([...thread, crew('r1'), crew('r2', other), crew('n1', peer, true), crew('r3', other)])
    expect(count(html, 'worker-reports')).toBe(1)
    expect(html).toContain('data-count="5"')
    expect(html).toContain('5 reports and notes from Add the invoices… and Hide Pages module')
    expect(html).not.toContain('needs you')
  })

  it('ends at the next message from the dork, the user or another dork', () => {
    const said: Block = { kind: 'assistant', id: 'a1', text: 'Both are in.', streaming: false, final: true, at: 11 }
    const html = render([...thread, crew('r1'), said, { kind: 'turn', id: 't1', outcome: 'done', finalId: 'a1', durationMs: 3, at: 11 }, crew('r2'), crew('r3', other)])
    expect(html).toContain('2 reports from Add the invoices table') // c2 and r1, before the dork spoke
    expect(html).toContain('2 reports from Add the invoices… and Hide Pages module')
    const user = render([...thread, { kind: 'user', id: 'u1', text: 'And?', at: 12 }, crew('r1', other)])
    expect(count(user, 'worker-reports')).toBe(0)
    expect(count(user, 'worker-report')).toBe(2)
    const note = render([...thread, crew('d1', { id: 'api', title: 'api' }, true), crew('r1', other)])
    expect(count(note, 'worker-reports')).toBe(0)
  })
})
