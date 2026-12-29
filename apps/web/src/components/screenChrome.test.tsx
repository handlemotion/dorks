import { beforeAll, describe, expect, it } from 'vite-plus/test'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router'
import type { Block } from '@dorks/shared'
import { MessageScroller, MessageScrollerProvider } from '@dorks/ui/message-scroller'
import { screenChrome, type ScreenOf } from '../lib/screenKind'
import { PhoneContext } from '../phone/context'
import { AgentStatus } from './AgentStatus'
import { ChatMessages, PeerKinds } from './ChatBlock'
import { ChatToc } from './ChatToc'
import { DorkAvatar } from './ChatList'
import { ThreadEnd, windowStart } from './SessionChat'

// The same turn in either screen: a question, a step of work, and an answer after it.
const at = Date.now() - 10 * 60_000
const blocks: Block[] = [
  { kind: 'user', id: 'u1', text: 'Fix the flaky reconnect.', at },
  { kind: 'assistant', id: 'a1', text: 'Looking at the bridge.', streaming: false, at: at + 1_000 },
  { kind: 'tool', id: 't1', name: 'Bash', summary: 'pnpm test bridge', input: { command: 'pnpm test bridge' }, status: 'ok', at: at + 2_000 },
  { kind: 'assistant', id: 'a2', text: 'Fixed: the flush waits for the handshake now.', final: true, streaming: false, at: at + 60_000 },
  { kind: 'turn', id: 'n1', outcome: 'done', finalId: 'a2', durationMs: 65_000, at: at + 65_000 },
  { kind: 'user', id: 'u2', text: 'And the tests?', at: at + 120_000 },
  // Another dork's note: on either screen, that dork's grey bubble with its face on its ball beside it.
  { kind: 'crew', id: 'c1', direction: 'in', peer: { id: 'hobbs', title: 'Hobbs' }, note: true, text: 'The nightly job builds the bridge too.', at: at + 130_000 },
  // A worker's note: in a dork's thread one folded line with its face; in a worker's transcript its bubble beside its face alone.
  { kind: 'crew', id: 'c2', direction: 'in', peer: { id: 'w1', title: 'Bump Node' }, note: true, text: 'The release workflow pins Node 22 too.', at: at + 140_000 },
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
function thread(view: ScreenOf, state: 'working' | 'idle' = 'working', list: Block[] = blocks) {
  const chrome = screenChrome(view)
  return render(
    <MessageScrollerProvider>
      <MessageScroller>
        <PeerKinds.Provider value={{ hobbs: 'dork', w1: 'worker' }}>
          <ChatMessages look={chrome.look} avatar={{ seed: 'dewey', worker: chrome.kind === 'worker' }} working={state === 'working'} blocks={list} agent="Claude" />
        </PeerKinds.Provider>
        <ThreadEnd end={chrome.end} avatar={{ seed: 'dewey' }} blocks={list} name="Claude" state={state} live="live" />
        <ChatToc blocks={list} hidden={!chrome.toc} />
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
  it('hides typing dots while running tools behind the scenes after confirming, then shows them while typing the reply', async () => {
    const workingBehindTheScenes: Block[] = [
      { kind: 'user', id: 'u1', text: 'me? u do it', at },
      { kind: 'assistant', id: 'a1', text: 'On it, creating that now.', streaming: false, at: at + 1_000 },
      { kind: 'tool', id: 't1', name: 'mcp__stripe__create_coupon', summary: 'Create coupon', status: 'running', at: at + 2_000 },
    ]
    const quiet = await thread(DORK, 'working', workingBehindTheScenes)
    expect(quiet).toContain('On it, creating that now.')
    expect(quiet).not.toContain('data-testid="dork-typing"')

    const typingReply: Block[] = [
      { kind: 'user', id: 'u1', text: 'me? u do it', at },
      { kind: 'assistant', id: 'a1', text: 'On it, creating that now.', streaming: false, at: at + 1_000 },
      { kind: 'tool', id: 't1', name: 'mcp__stripe__create_coupon', summary: 'Create coupon', status: 'ok', at: at + 2_000 },
      { kind: 'assistant', id: 'a2', text: 'Done — code is WOK100.', streaming: true, at: at + 5_000 },
    ]
    const bubbling = await thread(DORK, 'working', typingReply)
    expect(bubbling).toContain('On it, creating that now.')
    expect(bubbling).toContain('data-testid="dork-typing"')
  })
  it('folds a worker’s note to one line with its ball', () => {
    expect(html).toContain('data-testid="worker-note"')
    expect(html).toContain('Note from Bump Node')
    expect(html).not.toContain('· dork')
    const note = html.slice(html.indexOf('data-testid="worker-note"'))
    expect(note.match(/<span[^>]*class="dork-face [^>]*>/)?.[0]).not.toContain('data-fill="none"')
  })
  it('shows another dork’s note as its bubble beside its ball', () => {
    expect(html).toMatch(/data-from="dork"[\s\S]*data-testid="dork-says"[\s\S]*The nightly job builds the bridge too\./)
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
    it(`${name} draws its own agent without bubbles, typing dots or ball`, async () => {
      const html = await thread(view)
      expect(html).not.toContain('data-testid="dork-typing"')
      // The bubbles are the other sessions' notes alone, never this agent's words.
      expect(html.match(/data-testid="dork-says"/g)).toHaveLength(2)
      expect(html).not.toMatch(/data-testid="dork-says"[^]*?Looking at the bridge\./)
      expect(html).not.toContain('Note from')
    })
    it(`${name} shows a worker's note on its ball and an orchestrator's beside its face alone`, async () => {
      const html = await thread(view)
      const from = (kind: string) => html.slice(html.indexOf(`data-from="${kind}"`)).match(/<span[^>]*class="dork-face [^>]*>/)?.[0]
      expect(from('dork')).toContain('data-fill="none"')
      expect(from('worker')).not.toContain('data-fill="none"')
    })
  }
})

describe('the face a row wears', () => {
  it('is on its ball for a worker and alone for an orchestrator', () => {
    expect(renderToStaticMarkup(<DorkAvatar state="awake" seed="dewey" fill={screenChrome(DORK).face} />)).toContain('data-fill="none"')
    expect(renderToStaticMarkup(<DorkAvatar state="awake" seed="bridge" fill={screenChrome(SOLO).face} />)).not.toContain('data-fill="none"')
  })
})

describe('trailing tool rows while a worker is working', () => {
  const liveTurn: Block[] = [
    { kind: 'user', id: 'u1', text: 'Check the build.', at },
    { kind: 'tool', id: 't1', name: 'Read', summary: 'package.json', status: 'ok', at: at + 1_000 },
    { kind: 'assistant', id: 'a1', text: 'Checking the scripts.', streaming: false, at: at + 2_000 },
    { kind: 'tool', id: 't2', name: 'Bash', summary: 'pnpm test', status: 'ok', at: at + 3_000 },
    { kind: 'tool', id: 't3', name: 'Read', summary: 'vite.config.ts', status: 'ok', at: at + 4_000 },
  ] as Block[]

  it('omits the trailing tool summary above the live status line while keeping earlier ones', async () => {
    const html = await thread(WORKER, 'working', liveTurn)
    expect(html).toContain('Read a file')
    expect(html).not.toContain('Ran a command, read a file')
    expect(html).toContain('data-testid="agent-status"')
    expect(html).toContain('Claude is working')
  })

  it('shows the trailing tool summary once the worker is no longer working', async () => {
    const html = await thread(WORKER, 'idle', liveTurn)
    expect(html).toContain('Read a file')
    expect(html).toContain('Ran a command, read a file')
  })

  it('keeps the opening prompt visible when a working turn has more than two windows of tool calls', async () => {
    const longWorkingTurn: Block[] = [
      { kind: 'user', id: 'u1', text: 'clean up the reply and tap and hold feature', at },
      ...Array.from({ length: 60 }, (_, i) => ({
        kind: 'tool' as const,
        id: `t${i}`,
        name: 'Read',
        summary: `file-${i}.ts`,
        status: 'ok' as const,
        at: at + (i + 1) * 1_000,
      })),
    ] as Block[]
    const from = windowStart(longWorkingTurn, longWorkingTurn.length, 24, true)
    const html = await thread(WORKER, 'working', longWorkingTurn.slice(from))
    expect(html).toContain('clean up the reply and tap and hold feature')
    expect(html).toContain('Claude is working')
  })
})

describe('phone thread status line', () => {
  const renderPhoneStatus = (props: Parameters<typeof AgentStatus>[0]) =>
    renderToStaticMarkup(
      <PhoneContext.Provider value={true}>
        <AgentStatus {...props} />
      </PhoneContext.Provider>,
    )

  it('hides the bottom status line when sleeping, idle, waking, or creating', () => {
    for (const state of ['sleeping', 'idle', 'waking', 'creating'] as const) {
      expect(renderPhoneStatus({ name: 'Claude', state, live: 'live' })).toBe('')
    }
  })

  it('shows the running command status line at the bottom while working', () => {
    const html = renderPhoneStatus({
      name: 'Claude',
      state: 'working',
      live: 'live',
      tool: { kind: 'tool', id: 't1', name: 'Bash', summary: 'pnpm test', status: 'running', at },
    })
    expect(html).toContain('data-testid="agent-status"')
    expect(html).toContain('Running pnpm test')
  })

  it('keeps the error message visible without the status line when failed with a problem', () => {
    const html = renderPhoneStatus({ name: 'Claude', state: 'error', live: 'live', problem: 'Ran out of memory.' })
    expect(html).not.toContain('data-testid="agent-status"')
    expect(html).toContain('data-testid="agent-problem"')
    expect(html).toContain('Ran out of memory.')
  })
})
