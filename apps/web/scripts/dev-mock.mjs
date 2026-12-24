// Runs the web app against the in-memory mock server (no real dorks-server needed): `pnpm --filter @dorks/web dev:mock`.
// Vite injects the mock connection and proxies API requests to it.
// MOCK_CONFIGURED=1 skips the first-run setup. MOCK_PHONE_DEMO=1 seeds the phone preview's thread (scripts/phone-demo.mjs) before Vite starts.
// MOCK_ADE_DEMO=1 starts with builds and seeds dorks and workers for the desktop sidebar (scripts/ade-demo.mjs).
// MOCK_SEED=1 (`pnpm mock`, for screenshot_share) seeds the data the shots use (scripts/shots/scenarios.mjs), on a free port, and prints
// each scenario's page.
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createServer } from 'node:net'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { seedPhoneDemo } from './phone-demo.mjs'
import { seedAdeDemo } from './ade-demo.mjs'

const WEB = resolve(fileURLToPath(import.meta.url), '../..')
const ROOT = resolve(WEB, '../..')
const MOCK_CLI = resolve(ROOT, 'packages/client/src/mock-cli.ts')
const VP = resolve(ROOT, 'node_modules/.bin/vp')

const seeded = process.env.MOCK_SEED === '1'
const freePort = () =>
  new Promise((done) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address()
      s.close(() => done(String(port)))
    })
  })

const env = {
  ...process.env,
  MOCK_PORT: process.env.MOCK_PORT ?? (seeded ? await freePort() : '4747'),
  MOCK_TOKEN: process.env.MOCK_TOKEN ?? 'mock-owner-token',
  MOCK_CONFIGURED: process.env.MOCK_CONFIGURED ?? '1',
  ...(process.env.MOCK_ADE_DEMO === '1' || seeded ? { MOCK_BUILDS: '1' } : {}),
  ...(seeded ? { MOCK_TICK: process.env.MOCK_TICK ?? '60' } : {}),
}

// Start the mock server and Vite in parallel: Vite does not hit MOCK_PORT until a browser requests /api,
// so overlapping mock startup + seeding with Vite boot cuts several seconds off every start.
const mock = spawn('node', [MOCK_CLI], { cwd: WEB, stdio: ['ignore', 'pipe', 'inherit'], env })
const mockReady = new Promise((done, reject) => {
  let buf = ''
  mock.stdout.on('data', (chunk) => {
    process.stdout.write(chunk)
    buf = (buf + chunk).slice(-4000)
    if (/"ready":true/.test(buf)) done()
  })
  mock.once('exit', (code) => reject(new Error(`mock server exited (${code}) before it was ready`)))
})

// PORT, when a supervisor gives one (the web app's own 3000 otherwise).
const port = process.env.PORT ?? '3000'
const vpArgs = ['dev', '--port', port, '--host', '0.0.0.0']
const vite = existsSync(VP) ? spawn(VP, vpArgs, { cwd: WEB, stdio: 'inherit', env }) : spawn('pnpm', ['exec', 'vp', ...vpArgs], { cwd: WEB, stdio: 'inherit', env })

const stop = () => {
  mock.kill()
  vite.kill()
}
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
for (const child of [mock, vite]) child.on('exit', () => (stop(), process.exit(0)))

await mockReady
if (env.MOCK_PHONE_DEMO === '1') await seedPhoneDemo()
if (env.MOCK_ADE_DEMO === '1') await seedAdeDemo()
const pages = seeded ? await seedShots() : []
console.log(`\nMock server on http://127.0.0.1:${env.MOCK_PORT}. Open http://localhost:${port}/.\n`)
if (pages.length) console.log(`Pages, each after http://localhost:<this service's port>/\n${pages.join('\n')}\n`)

/** Seeds the shots' data once the mock answers. Each scenario's name and the path that opens it. */
async function seedShots() {
  const { scenarios, seed } = await import('../../../scripts/shots/scenarios.mjs')
  const base = `http://127.0.0.1:${env.MOCK_PORT}`
  const api = async (method, path, body) => {
    const headers = { authorization: `Bearer ${env.MOCK_TOKEN}`, 'content-type': 'application/json' }
    const res = await fetch(base + path, { method, headers, body: body && JSON.stringify(body) })
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status}`)
    return res.json()
  }
  const ids = await seed(api)
  const seen = new Map(scenarios.map((s) => [s.path(ids), s.name]).reverse())
  return [...seen].reverse().map(([path, name]) => `  ${name.padEnd(22)}${path.startsWith('?') ? path : '#' + path}`)
}
