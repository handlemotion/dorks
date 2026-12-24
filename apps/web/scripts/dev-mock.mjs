// Runs the web app against the in-memory mock server (no real dorks-server needed): `pnpm --filter @dorks/web dev:mock`.
// Vite injects the mock connection and proxies API requests to it.
// MOCK_CONFIGURED=1 skips the first-run setup. MOCK_PHONE_DEMO=1 seeds the phone preview's thread (scripts/phone-demo.mjs) before Vite starts.
// MOCK_ADE_DEMO=1 starts with builds and seeds dorks and workers for the desktop sidebar (scripts/ade-demo.mjs).
// MOCK_SEED=1 (`pnpm mock`, for screenshot_share) seeds the data the shots use (scripts/shots/scenarios.mjs), on a free port, and prints
// each scenario's page.
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { seedPhoneDemo } from './phone-demo.mjs'
import { seedAdeDemo } from './ade-demo.mjs'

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
const mock = spawn('node', ['../../packages/client/src/mock-cli.ts'], { stdio: 'inherit', env })
if (env.MOCK_PHONE_DEMO === '1') await seedPhoneDemo()
if (env.MOCK_ADE_DEMO === '1') await seedAdeDemo()
const pages = seeded ? await seedShots() : []
// PORT, when a supervisor gives one (the web app's own 3000 otherwise).
const port = process.env.PORT ?? '3000'
const vite = spawn('pnpm', ['exec', 'vp', 'dev', '--port', port, '--host', '0.0.0.0'], { stdio: 'inherit', env })
console.log(`\nMock server on http://127.0.0.1:${env.MOCK_PORT}. Open http://localhost:${port}/.\n`)
if (pages.length) console.log(`Pages, each after http://localhost:<this service's port>/\n${pages.join('\n')}\n`)

const stop = () => {
  mock.kill()
  vite.kill()
}
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
for (const child of [mock, vite]) child.on('exit', () => (stop(), process.exit(0)))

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
  for (let i = 0; i < 100; i++) {
    if (
      await api('GET', '/api/dorks').then(
        () => true,
        () => false,
      )
    )
      break
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  const ids = await seed(api)
  const seen = new Map(scenarios.map((s) => [s.path(ids), s.name]).reverse())
  return [...seen].reverse().map(([path, name]) => `  ${name.padEnd(22)}${path.startsWith('?') ? path : '#' + path}`)
}
