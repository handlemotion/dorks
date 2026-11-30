import { expect, it } from 'vite-plus/test'
import { resolveConnection, STORAGE_TOKEN, STORAGE_URL } from './connection'
import { externalLinkHref } from './desktop'
import { CLOUD_WORKSPACE, HOME_WORKSPACE, resolveTarget } from './place'
import { subagents } from './progress'
import type { Block } from '@dorks/shared'

const memory = () => {
  const m = new Map<string, string>()
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), dump: () => Object.fromEntries(m) }
}

// The one security property worth a test: a link must never plant credentials outside dev.
it('accepts ?server=&token= only in dev, so a link can never plant credentials', () => {
  const search = '?server=http://127.0.0.1:4747&token=abc'
  const prod = memory()
  expect(resolveConnection({ storage: prod, search, dev: false })).toBeNull()
  expect(prod.dump()).toEqual({})
  const dev = memory()
  expect(resolveConnection({ storage: dev, search, dev: true })).toEqual({ serverUrl: 'http://127.0.0.1:4747', token: 'abc', source: 'stored' })
  expect(dev.dump()).toEqual({ [STORAGE_URL]: 'http://127.0.0.1:4747', [STORAGE_TOKEN]: 'abc' })
})

it('opens external http(s)/mailto links in the browser while keeping in-app hash and same-origin links', () => {
  const origin = 'tauri://localhost'
  expect(externalLinkHref('https://github.com/handlemotion/dorks/pull/175', 'https://github.com/handlemotion/dorks/pull/175', '_blank', origin)).toBe('https://github.com/handlemotion/dorks/pull/175')
  expect(externalLinkHref('mailto:hi@example.com', 'mailto:hi@example.com', '', origin)).toBe('mailto:hi@example.com')
  expect(externalLinkHref('#/dorks?dork=1', 'tauri://localhost/#/dorks?dork=1', '', origin)).toBeNull()
  expect(externalLinkHref('/settings', 'http://localhost:3000/settings', '', 'http://localhost:3000')).toBeNull()
  expect(externalLinkHref('/preview', 'http://localhost:3000/preview', '_blank', 'http://localhost:3000')).toBe('http://localhost:3000/preview')
  expect(externalLinkHref('javascript:alert(1)', 'javascript:alert(1)', '_blank', origin)).toBeNull()
})

// Picking an org must land on the right server: the one that decides whose data the whole app shows.
it('resolves an org to its hosted server, this Mac, its one Mac, or asks', () => {
  const mac = (id: string, online = true) => ({ id, name: id, kind: 'mac' as const, online, lastSeenAt: null })
  const org = (servers: ReturnType<typeof mac>[] | { id: string; name: string; kind: 'hosted'; online: boolean; lastSeenAt: null }[], personal = false) => ({
    id: 'o',
    name: 'O',
    slug: null,
    logo: null,
    personal,
    plan: null,
    role: 'member',
    active: false,
    servers,
  })
  const hosted = { id: 'h', name: 'h', kind: 'hosted' as const, online: true, lastSeenAt: null }
  expect(resolveTarget(org([hosted]), null)).toEqual({ kind: 'remote', server: hosted })
  expect(resolveTarget(org([mac('me'), mac('mini')], true), 'me')).toEqual({ kind: 'home' })
  expect(resolveTarget(org([mac('mini')], true), null, 'mini')).toEqual({ kind: 'remote', server: mac('mini') })
  expect(resolveTarget(org([mac('me'), mac('r')]), 'me')).toEqual({ kind: 'home' })
  expect(resolveTarget(org([mac('r')]), null)).toEqual({ kind: 'remote', server: mac('r') })
  expect(resolveTarget(org([mac('r', false)]), null)).toMatchObject({ kind: 'choose', home: false })
  expect(resolveTarget(org([mac('r'), mac('s')]), null)).toMatchObject({ kind: 'choose', machines: [mac('r'), mac('s')] })
  expect(resolveTarget(org([]), null)).toEqual({ kind: 'choose', machines: [], home: false })
  // A Teams org without Macs runs on the Worker; one that still has a Mac stays on it until it moves.
  expect(resolveTarget({ ...org([]), plan: 'teams' }, null)).toMatchObject({ kind: 'cloud' })
  expect(resolveTarget({ ...org([mac('r')]), plan: 'teams' }, null)).toEqual({ kind: 'remote', server: mac('r') })
  // Both runtimes stay selectable on either plan. A Mac paired to a different org cannot back this one's local workspace.
  for (const plan of ['local', 'teams'] as const) {
    const paired = { ...org([mac('me')]), plan, cloudAvailable: true, runtime: 'mac' as const }
    expect(resolveTarget(paired, 'me', CLOUD_WORKSPACE)).toMatchObject({ kind: 'cloud' })
    expect(resolveTarget({ ...paired, runtime: 'cloud' }, 'me', HOME_WORKSPACE)).toEqual({ kind: 'home' })
    expect(resolveTarget({ ...paired, personal: true, servers: [] }, 'another-org-mac', HOME_WORKSPACE)).toMatchObject({ kind: 'cloud' })
  }
})

// A background agent outlives the turn, and the next message, that started it: its line stays while its task runs, then goes.
it('keeps a background subagent from an earlier turn while its task runs', () => {
  const bg = (status: 'running' | 'done'): Block => ({
    kind: 'tool',
    id: 'bg',
    name: 'Agent',
    summary: '',
    status: 'ok',
    preview: 'Async agent launched successfully.',
    input: { description: 'Run the e2e', run_in_background: true },
    task: { id: 't1', status, background: true, lastTool: 'Bash' },
  })
  const fg: Block = { kind: 'tool', id: 'fg', name: 'Agent', summary: '', status: 'ok', input: { description: 'Earlier agent' } }
  const thread = (task: Block): Block[] => [
    { kind: 'user', id: 'u1', text: 'go' },
    fg,
    task,
    { kind: 'turn', id: 't', outcome: 'done', durationMs: 1, at: 1 },
    { kind: 'user', id: 'u2', text: 'and?' },
  ]
  expect(subagents(thread(bg('running'))).map((a) => [a.title, a.status, a.step])).toEqual([['Run the e2e', 'running', 'Running']])
  expect(subagents(thread(bg('done')))).toEqual([])
})
