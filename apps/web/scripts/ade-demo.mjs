// Seeds the mock with an ADE's worth of work for the desktop sidebar (docs/modes.md, "App"): three dorks (two run workers) and the
// owner's own workers on the web and api builds and on the base machine. dev-mock.mjs runs it when MOCK_ADE_DEMO=1 (with MOCK_BUILDS=1).
const base = `http://127.0.0.1:${process.env.MOCK_PORT ?? '4747'}`
const headers = { authorization: `Bearer ${process.env.MOCK_TOKEN ?? 'mock-owner-token'}`, 'content-type': 'application/json' }
const call = async (method, path, body) => {
  const res = await fetch(base + path, { method, headers, body: body && JSON.stringify(body) })
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status}`)
  return res.json()
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export async function seedAdeDemo() {
  for (let i = 0; i < 100; i++) {
    try {
      await call('GET', '/api/dorks')
      break
    } catch {
      await sleep(100)
    }
  }
  const builds = await call('GET', '/api/builds')
  const build = (name) => builds.find((b) => b.name === name)?.id
  await call('POST', '/api/dorks', { title: 'Dove', mode: 'nerd', faceSeed: 'dove', message: 'Ship invoices this week: the table, the billing API and the page.' })
  await sleep(300)
  await call('POST', '/api/dorks', { title: 'Juno', mode: 'nerd', faceSeed: 'juno', message: 'Keep the onboarding flow fast and fix what slows it down.' })
  await sleep(300)
  await call('POST', '/api/dorks', { title: 'Pip', mode: 'nerd', faceSeed: 'pip', message: 'Introduce yourself' })
  for (const [repo, message, name] of [
    ['acme/web', 'Fix the flaky checkout test on Safari', 'web'],
    ['acme/web', 'Dark mode for the settings pages', 'web'],
    ['acme/api', 'Rate-limit the public search endpoint', 'api'],
    ['acme/docs', 'Document the new webhooks', undefined],
  ]) {
    await call('POST', '/api/dorks', { mode: 'code', repo, message, ...(name && build(name) ? { buildId: build(name) } : {}) })
    await sleep(150)
  }
  console.log(`ADE demo: http://localhost:${process.env.PORT ?? '3000'}/`)
}
