// Seeds the mock with a dork named Dove and a short conversation, for the phone preview (scripts/phone-preview.js, ?phone=Dove).
// dev-mock.mjs runs it before Vite starts when MOCK_PHONE_DEMO=1, so the preview has the same thread after every restart.
const base = `http://127.0.0.1:${process.env.MOCK_PORT ?? '4747'}`
const headers = { authorization: `Bearer ${process.env.MOCK_TOKEN ?? 'mock-owner-token'}`, 'content-type': 'application/json' }
const asks = [
  'Can you check the deploy logs from this morning?',
  'Who reviewed the billing migration?',
  'Anything left before Friday?',
  'Can you take a look at the onboarding flow on the phone? The cards feel cramped next to each other.',
  'Also the green send button looks a bit off in dark mode, can you compare it with the desktop one?',
  'Thanks!',
  'And what about the logs from the retry on the billing worker?',
  'Who reviewed the billing migration?',
  'Great, ask Sam to look at the table code too please',
  "What's left before Friday?",
  "Ok, let's get the release notes written up and send them to me before lunch.",
  "Ship it when it's green.",
  "One more thing before you go. Sam asked whether the billing launch still lands this week, and I said probably, but I'd like to be sure before I promise anything to finance. Can you walk me through the plan, what's left, and what could still slip? Keep it short if you can, I'll read it on my phone.",
]

const call = async (method, path, body) => {
  const res = await fetch(base + path, { method, headers, body: body && JSON.stringify(body) })
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status}`)
  return res.json()
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
/** Waits for the dork's turn to end, so each ask gets its own reply. */
const idle = async (id) => {
  for (let i = 0; i < 100; i++) {
    await sleep(100)
    const dorks = await call('GET', '/api/dorks')
    if (dorks.find((d) => d.id === id)?.state !== 'working') return
  }
}

export async function seedPhoneDemo() {
  for (let i = 0; i < 100; i++) {
    try {
      await call('GET', '/api/dorks')
      break
    } catch {
      await sleep(100)
    }
  }
  const [first, ...rest] = asks
  const { id } = await call('POST', '/api/dorks', { title: 'Dove', mode: 'nerd', faceSeed: 'dove', message: first })
  await sleep(300)
  await idle(id)
  for (const text of rest) {
    await call('POST', `/api/dorks/${id}/messages`, { text })
    await sleep(300)
    await idle(id)
  }
  console.log(`Phone preview: http://localhost:${process.env.PORT ?? '3000'}/?phone=Dove&attach`)
}
