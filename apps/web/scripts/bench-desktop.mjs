// Measures the desktop app's chat page in headless Chrome: the production web build (apps/web/dist/client, as the desktop shell
// serves it) against the in-memory mock server, seeded with long worker transcripts and a sidebar of working workers.
//   pnpm --filter @dorks/web build && node scripts/bench-desktop.mjs [--cpu 4] [--rounds 4] [--chats 6] [--working 12] [--json out.json]
//   --snapshot <prefix>: heap snapshots after the first and the last round (<prefix>-1.heapsnapshot, <prefix>-N.heapsnapshot).
//   --only open,idle,anatomy: some scenarios. --dist <dir>: another build (to compare two). --dev 1: the Vite dev server instead.
//   --idle-chat 1: the idle scenario in a working chat. --animations 1: the animations running in each open chat (round 1).
//   --categories <list>: more trace categories for --trace-open (blink.animations says why an animation is not composited).
//   --profile <file>: a CPU profile of one open. --trace-open <file>: a Chrome trace of one open (--selectors 1 adds selector stats,
//   --invalidations 1 style invalidations). --trace <file>: of the idle sidebar. --css <rules>: a style sheet added to the page (to switch
//   one animation off and see its share). --shot <png>: a screenshot (idle, anatomy). --debug 1: failed requests and console errors.
// Scenarios: open (each round opens every long chat from the sidebar and closes it again; per open: time to the transcript, the
// longest frame and long tasks while it draws; after each round, with a forced GC: JS heap, DOM nodes, listeners, documents),
// idle (6 s on the chat list with the working rows shimmering: main-thread time per second), anatomy (where an open chat's DOM nodes are).
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, createWriteStream } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { extname, join, normalize } from 'node:path'
import { startMockServer } from '../../../packages/client/src/mock-server.ts'

const args = new Map()
for (let i = 2; i < process.argv.length; i += 2) args.set(process.argv[i].replace(/^--/, ''), process.argv[i + 1])
const CPU = Number(args.get('cpu') ?? 4)
const ROUNDS = Number(args.get('rounds') ?? 4)
const CHATS = Number(args.get('chats') ?? 6)
const WORKING = Number(args.get('working') ?? 12)
const only = args.get('only')?.split(',')
const dist = args.get('dist') ?? new URL('../dist/client/', import.meta.url).pathname
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const median = (xs) => {
  const s = xs.filter((x) => typeof x === 'number' && Number.isFinite(x)).sort((a, b) => a - b)
  return s.length ? s[(s.length - 1) >> 1] : undefined
}
if (!existsSync(join(dist, 'index.html'))) throw new Error('no web build at ' + dist + ': run pnpm --filter @dorks/web build')

// --- The workspace: long worker chats, and workers that keep working (their sidebar titles shimmer).
const mock = await startMockServer({ port: 0, token: 'bench', configured: true, cloudSignedIn: !args.get('dev'), tick: 5 })
const api = (method, path, body) =>
  fetch(mock.url + path, { method, headers: { authorization: 'Bearer bench', 'content-type': 'application/json' }, body: body && JSON.stringify(body) }).then((r) => r.json())
const idle = async (id) => {
  for (let i = 0; i < 400 && mock.dorks.get(id)?.state === 'working'; i++) await sleep(20)
}
const code = (n) => '~~~ts\n' + Array.from({ length: 14 }, (_, i) => 'export function step' + n + '_' + i + '(input: string): number {\n  return input.length * ' + i + '\n}').join('\n') + '\n~~~'
const prose = (n) =>
  '## Pass ' +
  n +
  '\n\nI read the **reconnect handler** and the queue it flushes, then traced how a box resumes from a pause. The box resumed before the bridge finished its handshake, so messages queued during a pause could reach the agent in that gap.\n\n- Waits for the handshake before the flush\n- Backs off up to 30 s between attempts\n- Adds a test for two queued messages\n\nSee [the change](https://github.com/octocat/hello-world/pull/' +
  n +
  ') and `src/bridge/reconnect.ts`.'
const chats = []
for (let c = 0; c < CHATS; c++) {
  const { id } = await api('POST', '/api/dorks', { mode: 'code', repo: 'octocat/hello-world', title: 'Long chat ' + c, message: 'Start ' + c })
  await idle(id)
  for (let n = 0; n < 80; n++) {
    mock.append(id, { type: 'user_message', text: 'Chat ' + c + ' step ' + n + ': check the reconnect path again and tell me what changed.' })
    const tool = 'tool-' + n
    mock.append(id, { type: 'tool_use', toolId: tool, name: 'Bash', summary: 'pnpm test', input: { command: 'pnpm test --filter bridge' } })
    mock.append(id, { type: 'tool_result', toolId: tool, ok: true, preview: 'Test Files  3 passed (3)' })
    mock.append(id, { type: 'assistant_message', messageId: 'm-' + n, text: prose(n) + (n % 3 === 1 ? '\n\n' + code(n) : '') })
    mock.append(id, { type: 'turn_complete', durationMs: 1000, outcome: 'done', finalMessageId: 'm-' + n })
  }
  mock.append(id, { type: 'status', state: 'idle' })
  chats.push(id)
}
const working = []
for (let w = 0; w < WORKING; w++) {
  const { id } = await api('POST', '/api/dorks', { mode: 'code', repo: 'octocat/hello-world', title: 'Working on task number ' + w, message: 'Go ' + w })
  await idle(id)
  working.push(id)
}
// The mock finishes their turns: hold them working, as a long turn is.
const holdWorking = () => {
  for (const id of working) if (mock.dorks.get(id)?.state !== 'working') mock.append(id, { type: 'status', state: 'working' })
}
holdWorking()
const holder = setInterval(holdWorking, 250)

// --- The app, served as the desktop shell serves it, with the mock as its server.
const types = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.json': 'application/json',
  '.png': 'image/png',
}
// The desktop shell's config, and a stand-in for its Tauri bridge (commands resolve to nothing, events never fire).
const boot =
  '<script>window.__DORKS__={apiUrl:location.origin,ownerToken:"bench",mode:"app"};window.__TAURI__={core:{invoke:async(c)=>c==="update_status"?{state:"unsupported"}:c==="server_status"?{state:"running"}:null},event:{listen:async()=>()=>{},emit:async()=>{}}};</script>'
const files = createServer((req, res) => {
  // The app opens the signed-in account's personal org; this server plays that org with the mock (its routes under /api/cloud/orgs/<org>/).
  if (req.url.startsWith('/api/')) {
    const target = mock.url + req.url.replace(/^\/api\/cloud\/orgs\/[^/]+\/(?=api\/|realtime\/)/, '/')
    const headers = { ...req.headers }
    delete headers.host
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', async () => {
      try {
        const r = await fetch(target, { method: req.method, headers, body: chunks.length ? Buffer.concat(chunks) : undefined, duplex: 'half' })
        res.writeHead(r.status, Object.fromEntries([...r.headers].filter(([k]) => !['content-encoding', 'content-length', 'transfer-encoding'].includes(k))))
        if (!r.body) return res.end()
        for await (const chunk of r.body) res.write(chunk)
        res.end()
      } catch {
        res.destroy()
      }
    })
    req.on('close', () => {})
    return
  }
  const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^(\.\.[/\\])+/, '')
  const file = join(dist, path === '/' ? 'index.html' : path)
  if (!existsSync(file)) {
    res.writeHead(404)
    return res.end()
  }
  const body = readFileSync(file)
  res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' })
  res.end(extname(file) === '.html' ? body.toString().replace('</head>', () => boot + '</head>') : body)
})
await new Promise((r) => files.listen(0, '127.0.0.1', r))
let appUrl = 'http://127.0.0.1:' + files.address().port + '/'
// --dev 1: the Vite dev server instead of the build (readable names in a --profile; React's development build, so slower).
let vite
if (args.get('dev')) {
  const port = 3900 + Math.floor(Math.random() * 90)
  vite = spawn('pnpm', ['exec', 'vp', 'dev', '--host', '127.0.0.1', '--port', String(port), '--strictPort'], {
    cwd: new URL('..', import.meta.url).pathname,
    stdio: 'ignore',
    env: { ...process.env, MOCK_PORT: new URL(mock.url).port, MOCK_TOKEN: 'bench' },
  })
  appUrl = 'http://127.0.0.1:' + port + '/'
  for (let i = 0; i < 300; i++) {
    if (
      await fetch(appUrl).then(
        (r) => r.ok,
        () => false,
      )
    )
      break
    await sleep(100)
  }
}

// --- Chrome over CDP.
const profile = mkdtempSync(join(tmpdir(), 'bench-desktop-'))
const chrome = spawn(
  'google-chrome',
  ['--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + profile, '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--js-flags=--expose-gc', 'about:blank'],
  {
    stdio: ['ignore', 'ignore', 'pipe'],
  },
)
const wsUrl = await new Promise((resolve, reject) => {
  let buf = ''
  chrome.stderr.on('data', (d) => {
    buf += d
    const m = /DevTools listening on (ws:\S+)/.exec(buf)
    if (m) resolve(m[1])
  })
  chrome.on('exit', () => reject(new Error('chrome exited')))
})
const ws = new WebSocket(wsUrl)
await new Promise((r) => ws.addEventListener('open', r, { once: true }))
let nextId = 0
const pending = new Map()
const listeners = new Set()
ws.addEventListener('message', ({ data }) => {
  const msg = JSON.parse(data)
  if (msg.id !== undefined) {
    const p = pending.get(msg.id)
    pending.delete(msg.id)
    if (msg.error) p?.reject(new Error(msg.error.message))
    else p?.resolve(msg.result)
  } else for (const l of listeners) l(msg)
})
const send = (method, params = {}, sessionId) =>
  new Promise((resolve, reject) => {
    const id = ++nextId
    pending.set(id, { resolve, reject })
    ws.send(JSON.stringify({ id, method, params, sessionId }))
  })

async function openApp() {
  const { browserContextId } = await send('Target.createBrowserContext')
  const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId })
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true })
  const s = (m, p) => send(m, p, sessionId)
  await s('Runtime.enable')
  await s('Page.enable')
  await s('Performance.enable', { timeDomain: 'timeTicks' })
  await s('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false })
  await s('Emulation.setFocusEmulationEnabled', { enabled: true })
  await s('Page.addScriptToEvaluateOnNewDocument', {
    source:
      // Long tasks, React commits (a devtools hook stub that only counts) and every frame's length.
      '(()=>{const b=window.__bench={long:0,longCount:0,commits:0,frames:[]};' +
      "new PerformanceObserver((l)=>{for(const e of l.getEntries()){b.long+=e.duration;b.longCount++}}).observe({type:'longtask',buffered:true});" +
      'window.__REACT_DEVTOOLS_GLOBAL_HOOK__={supportsFiber:true,renderers:new Map(),inject(){return 1},onCommitFiberRoot(){b.commits++},onCommitFiberUnmount(){},onPostCommitFiberRoot(){},checkDCE(){}};' +
      // Frames are counted only while b.rec is set: a requestAnimationFrame loop asks for every frame itself.
      'let last=0;const tick=(t)=>{if(!b.rec){last=0;return}if(last)b.frames.push(t-last);last=t;requestAnimationFrame(tick)};' +
      'b.record=(on)=>{const was=b.rec;b.rec=on;if(on&&!was)requestAnimationFrame(tick)};})();',
  })
  if (args.get('debug')) {
    await s('Network.enable')
    listeners.add(
      (msg) =>
        msg.sessionId === sessionId && msg.method === 'Network.responseReceived' && msg.params.response.status >= 400 && console.log('HTTP', msg.params.response.status, msg.params.response.url),
    )
    listeners.add(
      (msg) =>
        msg.sessionId === sessionId &&
        msg.method === 'Runtime.consoleAPICalled' &&
        msg.params.type === 'error' &&
        console.log('console', JSON.stringify(msg.params.args.map((a) => a.value ?? a.description)).slice(0, 300)),
    )
  }
  // --css <rules>: a style sheet added to the page (to switch one animation off and see its share).
  if (args.get('css'))
    await s('Page.addScriptToEvaluateOnNewDocument', {
      source: 'document.addEventListener("DOMContentLoaded",()=>{const st=document.createElement("style");st.textContent=' + JSON.stringify(args.get('css')) + ';document.head.append(st)})',
    })
  await s('Page.navigate', { url: appUrl + '#/' })
  const value = async (expr) => (await s('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result.value
  const waitFor = async (expr, ms = 30000) => {
    const t0 = Date.now()
    for (;;) {
      if (await value(expr).catch(() => false)) return Date.now() - t0
      if (Date.now() - t0 > ms)
        throw new Error('timed out waiting for ' + expr + '; the page shows: ' + (await value('location.href+" "+document.body.innerText.slice(0,400)').catch((e) => String(e))))
      await sleep(15)
    }
  }
  await waitFor('document.body.innerText.includes("Long chat 0")')
  await s('Emulation.setCPUThrottlingRate', { rate: CPU })
  const metrics = async () => Object.fromEntries((await s('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]))
  const gc = async () => {
    await s('HeapProfiler.enable')
    for (let i = 0; i < 3; i++) await s('HeapProfiler.collectGarbage')
  }
  const snapshot = async (path) => {
    await s('HeapProfiler.enable')
    const out = createWriteStream(path)
    const l = (msg) => msg.sessionId === sessionId && msg.method === 'HeapProfiler.addHeapSnapshotChunk' && out.write(msg.params.chunk)
    listeners.add(l)
    await s('HeapProfiler.takeHeapSnapshot', { reportProgress: false })
    listeners.delete(l)
    await new Promise((r) => out.end(r))
  }
  const close = async () => {
    await send('Target.closeTarget', { targetId }).catch(() => {})
    await send('Target.disposeBrowserContext', { browserContextId }).catch(() => {})
  }
  return { s, value, waitFor, metrics, gc, snapshot, close }
}

const delta = (a, b) => Object.fromEntries(Object.keys(b).map((k) => [k, b[k] - (a[k] ?? 0)]))
const ms = (sec) => Math.round(sec * 1000)
const reset = 'window.__bench.long=0;window.__bench.longCount=0;window.__bench.commits=0;window.__bench.frames=[];window.__bench.record(true);true'
const quiet = 'window.__bench.long=0;window.__bench.longCount=0;window.__bench.commits=0;window.__bench.frames=[];window.__bench.record(false);true'
const frames =
  '(()=>{const f=window.__bench.frames;return {worst:Math.round(Math.max(0,...f)),over50:f.filter((x)=>x>50).length,long:Math.round(window.__bench.long),longCount:window.__bench.longCount,commits:window.__bench.commits}})()'

// --animations 1: the CSS animations and transitions running when an open chat has drawn (by name, with their element's classes).
const animationsNow =
  '(()=>{const n={};for(const a of document.getAnimations()){const t=a.effect&&a.effect.target;const k=(a.animationName||a.transitionProperty||a.constructor.name)+" "+a.playState+" | "+(t?(t.tagName+"."+String(t.className&&t.className.baseVal!==undefined?t.className.baseVal:t.className).slice(0,90)):"");n[k]=(n[k]||0)+1}return n})()'

async function scenarioOpen() {
  const app = await openApp()
  const rounds = []
  const opens = []
  await app.gc()
  const base = await app.metrics()
  for (let r = 1; r <= ROUNDS; r++) {
    for (const [c, id] of chats.entries()) {
      await app.value(reset)
      const profiling = args.get('profile') && r === 2 && c === 0
      const tracingOpen = args.get('trace-open') && r === 2 && c === 0
      const traced = []
      let traceDone
      if (tracingOpen) {
        traceDone = new Promise((resolve) => {
          const l = (msg) => {
            if (msg.method === 'Tracing.dataCollected') traced.push(...msg.params.value)
            if (msg.method === 'Tracing.tracingComplete') {
              listeners.delete(l)
              resolve()
            }
          }
          listeners.add(l)
        })
        await send('Tracing.start', {
          categories:
            'devtools.timeline,v8.execute,disabled-by-default-devtools.timeline' +
            (args.get('selectors') ? ',disabled-by-default-blink.debug' : '') +
            (args.get('invalidations') ? ',disabled-by-default-devtools.timeline.invalidationTracking,disabled-by-default-devtools.timeline.stack' : '') +
            (args.get('categories') ? ',' + args.get('categories') : ''),
          transferMode: 'ReportEvents',
        })
      }
      if (profiling) {
        await app.s('Profiler.enable')
        await app.s('Profiler.setSamplingInterval', { interval: 200 })
        await app.s('Profiler.start')
      }
      const before = await app.metrics()
      // Open it from the sidebar, as a click does.
      await app.value('(()=>{const a=document.querySelector(' + JSON.stringify('a[href*="' + id + '"]') + ');if(a)a.click();else location.hash="#/?dork=' + id + '";return true})()')
      const drawn = await app.waitFor('document.body.innerText.includes("Chat ' + c + ' step 79")')
      const running = args.get('animations') && r === 1 ? await app.value(animationsNow) : undefined
      await sleep(1200)
      const after = await app.metrics()
      if (running) console.log('animations', c, JSON.stringify(running))
      if (profiling) writeFileSync(args.get('profile'), JSON.stringify((await app.s('Profiler.stop')).profile))
      if (tracingOpen) {
        await send('Tracing.end')
        await traceDone
        writeFileSync(args.get('trace-open'), JSON.stringify(traced))
      }
      const f = await app.value(frames)
      const d = delta(before, after)
      opens.push({
        drawnMs: drawn,
        worstFrame: f.worst,
        framesOver50: f.over50,
        longTaskMs: f.long,
        commits: f.commits,
        scriptMs: ms(d.ScriptDuration),
        styleMs: ms(d.RecalcStyleDuration),
        layoutMs: ms(d.LayoutDuration),
        nodes: after.Nodes,
      })
      // Close it: back to the chat list.
      await app.value('location.hash="#/";true')
      await sleep(400)
    }
    await sleep(500)
    await app.gc()
    const m = await app.metrics()
    rounds.push({ round: r, heapMB: +(m.JSHeapUsedSize / 1048576).toFixed(1), nodes: m.Nodes, listeners: m.JSEventListeners, documents: m.Documents, frames: m.Frames })
    console.log('round', JSON.stringify(rounds.at(-1)))
    const prefix = args.get('snapshot')
    if (prefix && (r === 1 || r === ROUNDS)) await app.snapshot(prefix + '-' + r + '.heapsnapshot')
  }
  await app.close()
  const per = Object.fromEntries(Object.keys(opens[0]).map((k) => [k, median(opens.map((o) => o[k]))]))
  const first = rounds[0]
  const last = rounds.at(-1)
  const mean = (k) => Math.round(opens.reduce((a, o) => a + o[k], 0) / opens.length)
  return {
    open: per,
    openMean: Object.fromEntries(Object.keys(opens[0]).map((k) => [k, mean(k)])),
    opens,
    baseHeapMB: +(base.JSHeapUsedSize / 1048576).toFixed(1),
    rounds,
    growthPerRound: {
      heapMB: +((last.heapMB - first.heapMB) / Math.max(1, ROUNDS - 1)).toFixed(2),
      nodes: Math.round((last.nodes - first.nodes) / Math.max(1, ROUNDS - 1)),
      listeners: Math.round((last.listeners - first.listeners) / Math.max(1, ROUNDS - 1)),
    },
  }
}

async function scenarioIdle() {
  const app = await openApp()
  // --idle-chat 1: sit in a working chat (its status line shimmers, its face moves) instead of on the chat list.
  if (args.get('idle-chat') && working[0]) {
    await app.value('(()=>{document.querySelector(' + JSON.stringify('a[href*="' + working[0] + '"]') + ').click();return true})()')
    await app.waitFor('document.body.innerText.includes("Go 0")')
  }
  await sleep(2000)
  await app.value(quiet)
  const tracing = args.get('trace')
  const events = []
  let done
  if (tracing) {
    done = new Promise((resolve) => {
      const l = (msg) => {
        if (msg.method === 'Tracing.dataCollected') events.push(...msg.params.value)
        if (msg.method === 'Tracing.tracingComplete') {
          listeners.delete(l)
          resolve()
        }
      }
      listeners.add(l)
    })
    await send('Tracing.start', {
      categories: 'devtools.timeline,v8.execute,blink.animations,disabled-by-default-devtools.timeline' + (args.get('categories') ? ',' + args.get('categories') : ''),
      transferMode: 'ReportEvents',
    })
  }
  const before = await app.metrics()
  await sleep(6000)
  const after = await app.metrics()
  if (tracing) {
    await send('Tracing.end')
    await done
    writeFileSync(tracing, JSON.stringify(events))
  }
  const d = delta(before, after)
  const f = await app.value(frames)
  const shimmering = await app.value('document.querySelectorAll(".title-shimmer").length')
  const statusShimmering = await app.value('document.querySelectorAll(".status-shimmer").length')
  if (args.get('debug'))
    console.log(
      'rows',
      await app.value('JSON.stringify([...document.querySelectorAll("a[href*=dork]")].map((a)=>[a.textContent,a.dataset.working]))'),
      JSON.stringify((await api('GET', '/api/dorks')).map?.((d) => d.state) ?? 'not a list'),
    )
  if (args.get('shot')) writeFileSync(args.get('shot'), Buffer.from((await app.s('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  await app.close()
  const perSec = (x) => Math.round(ms(x) / 6)
  return {
    shimmering,
    statusShimmering,
    taskMsPerSec: perSec(d.TaskDuration),
    styleMsPerSec: perSec(d.RecalcStyleDuration),
    layoutMsPerSec: perSec(d.LayoutDuration),
    scriptMsPerSec: perSec(d.ScriptDuration),
    longTaskMs: f.long,
  }
}

/** Where an open chat's DOM nodes are: the heaviest path down from <body>, with each level's biggest children. */
async function scenarioAnatomy() {
  const app = await openApp()
  // A chat opened before, so the lazy code highlighter is loaded as it is in use.
  if (chats[1]) {
    await app.value('(()=>{document.querySelector(' + JSON.stringify('a[href*="' + chats[1] + '"]') + ').click();return true})()')
    await app.waitFor('document.body.innerText.includes("Chat 1 step 79")')
    await sleep(1500)
    await app.value('location.hash="#/";true')
    await sleep(500)
  }
  await app.value('(()=>{const a=document.querySelector(' + JSON.stringify('a[href*="' + chats[0] + '"]') + ');a.click();return true})()')
  await app.waitFor('document.body.innerText.includes("Chat 0 step 79")')
  // Right as it draws: code blocks on screen still plain (not yet highlighted) vs highlighted.
  const codeNow = await app.value(
    '(()=>{const v=document.querySelector("[data-slot=message-scroller-viewport]").getBoundingClientRect();const cards=[...document.querySelectorAll("[data-slot=message-scroller-viewport] pre, [data-slot=message-scroller-viewport] diffs-container, [data-slot=message-scroller-viewport] [data-code]")];const on=(el)=>{const r=el.getBoundingClientRect();return r.bottom>v.top&&r.top<v.bottom};return {plainOnScreen:cards.filter((c)=>c.tagName==="PRE"&&!c.closest("diffs-container")&&on(c)).length,highlighted:cards.filter((c)=>c.tagName!=="PRE").length,plain:cards.filter((c)=>c.tagName==="PRE"&&!c.closest("diffs-container")).length}})()',
  )
  await sleep(1500)
  const out =
    await app.value(`(()=>{const count=(el)=>el.getElementsByTagName('*').length;const name=(el)=>el.tagName.toLowerCase()+(el.id?'#'+el.id:'')+[...el.attributes].filter(a=>a.name.startsWith('data-')).map(a=>'['+a.name+']').join('')+(typeof el.className==='string'&&el.className?'.'+el.className.split(' ').slice(0,3).join('.'):'');
    const lines=[];let el=document.body;for(let d=0;d<14&&el;d++){const kids=[...el.children].map(k=>[count(k)+1,k]).sort((a,b)=>b[0]-a[0]);lines.push(d+' '+name(el).slice(0,90)+' '+(count(el)+1)+' <- '+kids.slice(0,4).map(([n,k])=>n+' '+name(k).slice(0,50)).join(' | '));el=kids[0]?.[1]}
    const msgs=[...document.querySelectorAll('[data-message-id]')];lines.push('messages '+msgs.length+' nodes in them '+msgs.reduce((a,m)=>a+count(m),0));
    const tags={};for(const e of document.getElementsByTagName('*')){const t=e.tagName.toLowerCase();tags[t]=(tags[t]||0)+1}lines.push(JSON.stringify(Object.entries(tags).sort((a,b)=>b[1]-a[1]).slice(0,14)));return lines.join('\\n')})()`)
  if (args.get('shot')) writeFileSync(args.get('shot'), Buffer.from((await app.s('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  await app.close()
  return JSON.stringify(codeNow) + '\n' + out
}

const scenarios = { open: scenarioOpen, idle: scenarioIdle, anatomy: scenarioAnatomy }
const results = {}
try {
  for (const [name, fn] of Object.entries(scenarios)) {
    if (only && !only.includes(name)) continue
    results[name] = await fn()
    console.log(name, JSON.stringify(results[name]))
  }
  if (args.get('json')) writeFileSync(args.get('json'), JSON.stringify(results, null, 2))
} finally {
  clearInterval(holder)
  vite?.kill()
  ws.close()
  const exited = new Promise((resolve) => chrome.once('exit', resolve))
  chrome.kill()
  await exited
  files.close()
  await mock.close()
  rmSync(profile, { recursive: true, force: true, maxRetries: 5 })
}
process.exit(0)
