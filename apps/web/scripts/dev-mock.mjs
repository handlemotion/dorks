// Runs the web app against the in-memory mock server (no real dorks-server needed): `pnpm --filter @dorks/web dev:mock`.
// Vite injects the mock connection and proxies API requests to it.
// MOCK_CONFIGURED=1 skips the first-run setup. MOCK_PHONE_DEMO=1 seeds the phone preview's thread (scripts/phone-demo.mjs) before Vite starts.
// MOCK_ADE_DEMO=1 starts with builds and seeds dorks and workers for the desktop sidebar (scripts/ade-demo.mjs).
import { spawn } from 'node:child_process'
import { seedPhoneDemo } from './phone-demo.mjs'
import { seedAdeDemo } from './ade-demo.mjs'

const env = {
  ...process.env,
  MOCK_PORT: process.env.MOCK_PORT ?? '4747',
  MOCK_TOKEN: process.env.MOCK_TOKEN ?? 'mock-owner-token',
  MOCK_CONFIGURED: process.env.MOCK_CONFIGURED ?? '1',
  ...(process.env.MOCK_ADE_DEMO === '1' ? { MOCK_BUILDS: '1' } : {}),
}
const mock = spawn('node', ['../../packages/client/src/mock-cli.ts'], { stdio: 'inherit', env })
if (env.MOCK_PHONE_DEMO === '1') await seedPhoneDemo()
if (env.MOCK_ADE_DEMO === '1') await seedAdeDemo()
// PORT, when a supervisor gives one (the web app's own 3000 otherwise).
const port = process.env.PORT ?? '3000'
const vite = spawn('pnpm', ['exec', 'vp', 'dev', '--port', port, '--host', '0.0.0.0'], { stdio: 'inherit', env })
console.log(`\nMock server on http://127.0.0.1:${env.MOCK_PORT}. Open http://localhost:${port}/.\n`)

const stop = () => {
  mock.kill()
  vite.kill()
}
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
for (const child of [mock, vite]) child.on('exit', () => (stop(), process.exit(0)))
