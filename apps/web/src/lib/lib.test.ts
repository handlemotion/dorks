import { expect, it } from 'vite-plus/test'
import { resolveConnection, STORAGE_TOKEN, STORAGE_URL } from './connection'
import { externalLinkHref } from './desktop'
import { cloudOrgClientConfig, resolveTarget } from './place'
import { progressTurns, subagents } from './progress'
import { formatWebPath, parseWebPath } from './webRouting'
import type { Block } from '@dorks/shared'

const memory = () => {
  const m = new Map<string, string>()
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), dump: () => Object.fromEntries(m) }
}

// The one security property worth a test: a link must never plant credentials outside dev.
it('accepts ?server=&token= only in dev, so a link can never plant credentials', () => {
  const search = '?server=http://127.0.0.1:4747&token=abc'
  const prod = memory()
  prod.setItem(STORAGE_URL, 'http://127.0.0.1:4747')
  prod.setItem(STORAGE_TOKEN, 'old-token')
  expect(resolveConnection({ storage: prod, search, dev: false })).toBeNull()
  expect(prod.dump()).toEqual({ [STORAGE_URL]: 'http://127.0.0.1:4747', [STORAGE_TOKEN]: 'old-token' })
  const dev = memory()
  expect(resolveConnection({ storage: dev, search, dev: true })).toEqual({ serverUrl: 'http://127.0.0.1:4747', token: 'abc', source: 'dev' })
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

it('uses the hosted workspace even when an organization previously ran on a Mac', () => {
  const personal = {
    id: 'o',
    name: 'Personal',
    slug: null,
    logo: null,
    personal: true,
    plan: 'local' as const,
    role: 'owner',
    active: true,
    runtime: 'mac' as const,
    servers: [{ id: 'mac', name: 'Mac', kind: 'mac' as const, online: true, lastSeenAt: null }],
  }
  expect(resolveTarget({ ...personal, cloudAvailable: true })).toMatchObject({ kind: 'cloud' })
  expect(resolveTarget({ ...personal, cloudAvailable: false })).toEqual({ kind: 'home' })
  expect(resolveTarget(null)).toEqual({ kind: 'home' })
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

// A subagent call its turn ended without answering (the agent restarted mid-turn) is not running, even with no result.
it('does not show a subagent as running once its turn ended without its result', () => {
  const cut: Block = { kind: 'tool', id: 'a1', name: 'Agent', summary: '', status: 'running', at: 1, input: { description: 'Explore local send path' } }
  const child: Block = { kind: 'tool', id: 'c1', name: 'Bash', summary: 'rg send', status: 'running', parentId: 'a1' }
  const open: Block[] = [{ kind: 'user', id: 'u1', text: 'go' }, cut, child]
  expect(subagents(open).map((a) => a.status)).toEqual(['running'])
  const ended: Block[] = [...open, { kind: 'turn', id: 't', outcome: 'failed', durationMs: 1, at: 2 }]
  expect(subagents(ended).map((a) => [a.status, a.step])).toEqual([['done', undefined]])
  expect(subagents([...ended, { kind: 'user', id: 'u2', text: 'after restart' }])).toEqual([])
})

it('names a message of only an image in Progress instead of leaving its work without a message', () => {
  const tool = (id: string) => ({ kind: 'tool', id, name: 'Read', input: {}, status: 'done' }) as unknown as Block
  const blocks = [
    { kind: 'user', id: 'u1', text: 'Make the faces rounder' },
    tool('a'),
    { kind: 'user', id: 'u2', text: '![shot.png](dorks-image:0123456789abcdef0123456789abcdef)' },
    tool('b'),
    { kind: 'user', id: 'u3', text: '![a](dorks-image:0123456789abcdef0123456789abcdef)\n\n![b](dorks-image:0123456789abcdef0123456789abcdef)' },
    tool('c'),
  ] as Block[]
  expect(progressTurns(blocks).map((turn) => turn.prompt)).toEqual(['Make the faces rounder', 'Image', '2 images'])
})

it('parses and formats clean dorks.build/<orgslug> web routes', () => {
  expect(parseWebPath('/acme')).toEqual({ orgSlug: 'acme', innerPath: '/' })
  expect(parseWebPath('/acme/dorks')).toEqual({ orgSlug: 'acme', innerPath: '/dorks' })
  expect(parseWebPath('/acme/settings/organization')).toEqual({ orgSlug: 'acme', innerPath: '/settings/organization' })
  expect(parseWebPath('/app')).toEqual({ orgSlug: null, innerPath: '/' })
  expect(parseWebPath('/app/builds')).toEqual({ orgSlug: null, innerPath: '/builds' })
  expect(parseWebPath('/dorks')).toEqual({ orgSlug: null, innerPath: '/dorks' })

  expect(formatWebPath('/', 'acme')).toBe('/acme')
  expect(formatWebPath('/dorks', 'acme')).toBe('/acme/dorks')
  expect(formatWebPath('/settings/account', 'acme')).toBe('/acme/settings/account')
  expect(formatWebPath('/dorks', null)).toBe('/app/dorks')
  expect(formatWebPath('/dev/faces', 'acme')).toBe('/dev/faces')
})

it('connects plain browsers directly to Dorks Cloud when cloudUrl is supplied', () => {
  const prod = memory()
  expect(resolveConnection({ storage: prod, search: '', dev: false, cloudUrl: 'https://api.dorks.build/' })).toEqual({
    serverUrl: 'https://api.dorks.build',
    token: '',
    source: 'web',
  })
  const orgCfg = cloudOrgClientConfig({ serverUrl: 'https://api.dorks.build', token: '', source: 'web' }, { id: 'org_1', personal: false, plan: 'teams' })
  expect(orgCfg).toMatchObject({
    baseUrl: 'https://api.dorks.build/v1/orgs/org_1',
    token: undefined,
    credentials: 'include',
    imageBaseUrl: 'https://api.dorks.build/v1/orgs/org_1/api',
    cloud: { realtimeUrl: 'https://api.dorks.build/v1/realtime/orgs/org_1', presence: true },
  })
})

it('never falls back to browser direct-cloud mode inside the desktop shell when runtime config is missing', () => {
  const prod = memory()
  expect(resolveConnection({ isDesktopShell: true, storage: prod, search: '', dev: false, cloudUrl: 'https://api.dorks.build/' })).toBeNull()
  expect(
    resolveConnection({
      desktop: { apiUrl: 'http://127.0.0.1:4747', ownerToken: 'tok' },
      isDesktopShell: true,
      storage: prod,
      search: '',
      dev: false,
      cloudUrl: 'https://api.dorks.build/',
    }),
  ).toEqual({
    serverUrl: 'http://127.0.0.1:4747',
    token: 'tok',
    source: 'desktop',
  })
})
