import { beforeAll, describe, expect, it } from 'vite-plus/test'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router'
import type { Block } from '@dorks/shared'
import { MessageScroller, MessageScrollerProvider } from '@dorks/ui/message-scroller'
import { screenChrome, type ScreenOf } from '../lib/screenKind'
import { ChatMessages } from './ChatBlock'
import { ChatToc } from './ChatToc'
import { DorkAvatar } from './ChatList'
import { ThreadEnd } from './SessionChat'

// The same turn in either screen: a question, a step of work, and an answer after it.
const at = Date.now() - 10 * 60_000
const blocks: Block[] = [
  { kind: 'user', id: 'u1', text: 'Fix the flaky reconnect.', at },
  { kind: 'assistant', id: 'a1', text: 'Looking at the bridge.', streaming: false, at: at + 1_000 },
  { kind: 'tool', id: 't1', name: 'Bash', summary: 'pnpm test bridge', input: { command: 'pnpm test bridge' }, status: 'ok', at: at + 2_000 },
  { kind: 'assistant', id: 'a2', text: 'Fixed: the flush waits for the handshake now.', final: true, streaming: false, at: at + 60_000 },
  { kind: 'turn', id: 'n1', outcome: 'done', finalId: 'a2', durationMs: 65_000, at: at + 65_000 },
  { kind: 'user', id: 'u2', text: 'And the tests?', at: at + 120_000 },
  // Another dork's note: in a dork's thread its face is in the rail; in a worker's transcript, its name alone.
  { kind: 'crew', id: 'c1', direction: 'in', peer: { id: 'hobbs', title: 'Hobbs' }, note: true, text: 'The nightly job builds the bridge too.', at: at + 130_000 },
] as Block[]

const DORK: ScreenOf = { mode: 'nerd' }
const WORKER: ScreenOf = { mode: 'code', parentId: 'dewey' }
const SOLO: ScreenOf = { mode: 'code' }

/** Draws `node` as the page at /, so its links have a router. */
async function render(node: ReactNode) {
  const router = createRouter({ routeTree: createRootRoute({ component: () => node }), history: createMemoryHistory({ initialEntries: ['/'] }) })
  await router.load()
  return renderToStaticMarkup(<RouterProvider router={router} />)
}

/** The thread, its end and its index ticks as SessionChat draws them for this kind of screen. */
function thread(view: ScreenOf, state: 'working' | 'idle' = 'working') {
  const chrome = screenChrome(view)
  return render(
    <MessageScrollerProvider>
      <MessageScroller>
        <ChatMessages look={chrome.look} avatar={{ seed: 'dewey', worker: chrome.face === 'none' }} blocks={blocks} agent="Claude" />
        <ThreadEnd end={chrome.end} avatar={{ seed: 'dewey' }} name="Claude" state={state} live="live" />
        <ChatToc blocks={blocks} hidden={!chrome.toc} />
      </MessageScroller>
    </MessageScrollerProvider>,
  )
}

describe('a dork’s screen', () => {
  let html = ''
  beforeAll(async () => {
    html = await thread(DORK)
  })
  it('is message bubbles ending in typing dots', () => {
    expect(html).toContain('data-testid="dork-says"')
    expect(html).toContain('data-testid="dork-typing"')
    expect(html).toContain('data-testid="dork-ball"')
  })
  it('has none of a worker’s transcript chrome', () => {
    expect(html).not.toContain('Worked for')
    expect(html).not.toContain('data-testid="turn-worked"')
    expect(html).not.toContain('data-testid="agent-status"')
    expect(html).not.toContain('is working')
    expect(html).not.toContain('pnpm test bridge')
  })
})

describe('a worker’s screen', () => {
  for (const [name, view] of [
    ['a dork’s worker', WORKER],
    ['a coding session of its own', SOLO],
  ] as const) {
    it(`${name} is the coding transcript with its status line`, async () => {
      const html = await thread(view)
      expect(html).toContain('data-testid="turn-worked"')
      expect(html).toContain('Worked for')
      expect(html).toContain('data-testid="agent-status"')
      expect(html).toContain('Claude is working')
      expect(html).not.toContain('Dork is')
    })
    it(`${name} has no bubbles, typing dots or ball`, async () => {
      const html = await thread(view)
      expect(html).not.toContain('data-testid="dork-says"')
      expect(html).not.toContain('data-testid="dork-typing"')
      expect(html).not.toContain('data-testid="dork-ball"')
      // Every face on a worker's screen is a face alone: no dork's ball, not even beside a dork's note.
      const faces = html.match(/<span[^>]*class="dork-face [^>]*>/g) ?? []
      for (const face of faces) expect(face).toContain('data-fill="none"')
    })
  }
})

describe('the face a row wears', () => {
  it('is on its ball for a dork and alone for a worker', () => {
    expect(renderToStaticMarkup(<DorkAvatar state="awake" seed="dewey" fill={screenChrome(DORK).face} />)).not.toContain('data-fill="none"')
    expect(renderToStaticMarkup(<DorkAvatar state="awake" seed="bridge" fill={screenChrome(SOLO).face} />)).toContain('data-fill="none"')
  })
})
