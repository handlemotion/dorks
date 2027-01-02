// Measures the iPhone thread (assets/generated/thread.html) in headless Chrome, with this script playing the native host
// (SessionThread): it injects window.__DORKS_PHONE__, answers the thread's fetch and module messages over a CDP binding, and counts
// the bridge traffic both ways. The workspace is the in-memory mock server, seeded with a long worker transcript.
//   node scripts/bench-thread.mjs [--runs 5] [--cpu 4] [--rtt 120] [--assets <dir with thread.html and threadModules.js>] [--json out.json]
//   --batch 0: the host injects each message on its own, as it did before threadBridge.
//   --only open,scroll: some scenarios. --steps n: wheel steps in scroll. --diag 1: the DOM mutations during scroll.
//   --trace selectors|timeline: a Chrome trace of the scroll (selector stats, or style invalidations). --trace-open <file>: of the open.
// Scenarios: open (cold document to first message), scroll (6 s of flicking up the transcript, drawing older messages), stream (an answer growing token by
// token), switch (a second chat in the same document, as the pager's warm page does). Numbers are medians.
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { startMockServer } from "../../../packages/client/src/mock-server.ts";
import { threadBridge } from "../src/lib/threadBridge.ts";
import { INITIAL_THREAD_PAGE_SIZE } from "../src/lib/threadProtocol.ts";

const args = new Map();
for (let i = 2; i < process.argv.length; i += 2) args.set(process.argv[i].replace(/^--/, ""), process.argv[i + 1]);
const RUNS = Number(args.get("runs") ?? 5);
const CPU = Number(args.get("cpu") ?? 4);
const RTT = Number(args.get("rtt") ?? 120);
const assets = args.get("assets") ?? new URL("../assets/generated/", import.meta.url).pathname;
const only = args.get("only")?.split(",");
const html = readFileSync(join(assets, "thread.html"));
const { threadModule } = await import(pathToFileURL(join(assets, "threadModules.js")).href);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const median = (xs) => {
  const s = xs.filter((x) => typeof x === "number" && Number.isFinite(x)).sort((a, b) => a - b);
  return s.length ? s[(s.length - 1) >> 1] : undefined;
};

// --- The workspace: a worker with a long transcript (prose, lists, code, tool calls), and a second, short chat.
const mock = await startMockServer({ port: 0, token: "bench", configured: true, tick: 5 });
const api = (method, path, body) =>
  fetch(mock.url + path, { method, headers: { authorization: "Bearer bench", "content-type": "application/json" }, body: body && JSON.stringify(body) }).then((r) => r.json());
const idle = async (id) => {
  for (let i = 0; i < 200 && mock.dorks.get(id)?.state === "working"; i++) await sleep(20);
};
const long = (await api("POST", "/api/dorks", { mode: "code", repo: "octocat/hello-world", title: "Long transcript", message: "Start" })).id;
const other = (await api("POST", "/api/dorks", { mode: "code", repo: "octocat/hello-world", title: "Second chat", message: "Hello" })).id;
await idle(long);
await idle(other);
const code = (n) => "~~~ts\n" + Array.from({ length: 14 }, (_, i) => "export function step" + n + "_" + i + "(input: string): number {\n  return input.length * " + i + "\n}").join("\n") + "\n~~~";
const prose = (n) =>
  "## Pass " +
  n +
  "\n\nI read the **reconnect handler** and the queue it flushes, then traced how a box resumes from a pause. The box resumed before the bridge finished its handshake, so messages queued during a pause could reach the agent in that gap.\n\n- Waits for the handshake before the flush\n- Backs off up to 30 s between attempts\n- Adds a test for two queued messages\n\nSee [the change](https://github.com/octocat/hello-world/pull/" +
  n +
  ") and `src/bridge/reconnect.ts`.";
for (let n = 0; n < 160; n++) {
  mock.append(long, { type: "user_message", text: "Step " + n + ": can you check the reconnect path again and tell me what changed? " + "Also the queue. ".repeat(n % 4) });
  const tool = "tool-" + n;
  mock.append(long, { type: "tool_use", toolId: tool, name: "Bash", summary: "pnpm test", input: { command: "pnpm test --filter bridge" } });
  mock.append(long, { type: "tool_result", toolId: tool, ok: true, preview: "Test Files  3 passed (3)" });
  mock.append(long, { type: "assistant_message", messageId: "m-" + n, text: prose(n) + (n % 3 === 0 ? "\n\n" + code(n) : "") });
  mock.append(long, { type: "turn_complete", durationMs: 1000, outcome: "done", finalMessageId: "m-" + n });
}
mock.append(long, { type: "status", state: "idle" });

// --- The document, served as the app loads it (one local file).
const files = createServer((req, res) => {
  res.writeHead(200, { "content-type": "text/html" });
  res.end(html);
});
await new Promise((r) => files.listen(0, "127.0.0.1", r));
const docUrl = "http://127.0.0.1:" + files.address().port + "/thread.html";

// --- Chrome over CDP.
const profile = mkdtempSync(join(tmpdir(), "bench-thread-"));
const chrome = spawn("google-chrome", ["--headless=new", "--remote-debugging-port=0", "--user-data-dir=" + profile, "--no-first-run", "--no-default-browser-check", "--disable-gpu", "about:blank"], {
  stdio: ["ignore", "ignore", "pipe"],
});
const wsUrl = await new Promise((resolve, reject) => {
  let buf = "";
  chrome.stderr.on("data", (d) => {
    buf += d;
    const m = /DevTools listening on (ws:\S+)/.exec(buf);
    if (m) resolve(m[1]);
  });
  chrome.on("exit", () => reject(new Error("chrome exited")));
});
const ws = new WebSocket(wsUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let nextId = 0;
const pending = new Map();
const listeners = new Set();
ws.addEventListener("message", ({ data }) => {
  const msg = JSON.parse(data);
  if (msg.id !== undefined) {
    const p = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) p?.reject(new Error(msg.error.message));
    else p?.resolve(msg.result);
  } else for (const l of listeners) l(msg);
});
const send = (method, params = {}, sessionId) =>
  new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params, sessionId }));
  });

/** One WKWebView: a fresh browser context and page, with the host wired in. */
async function openThread({ session, page }) {
  const { browserContextId } = await send("Target.createBrowserContext");
  const { targetId } = await send("Target.createTarget", { url: "about:blank", browserContextId });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  const s = (m, p) => send(m, p, sessionId);
  const bridge = { toHost: 0, toHostBytes: 0, toPage: 0, toPageBytes: 0 };
  const config = {
    channel: "bench",
    session,
    baseUrl: mock.url,
    appearance: "light",
    insets: { top: 103, bottom: 74 },
    user: { id: "u1", name: "Bench", email: "bench@example.com" },
    ...(page ? { page } : {}),
  };
  const evalInPage = (expr) => s("Runtime.evaluate", { expression: expr, awaitPromise: false }).catch(() => {});
  const inject = (text) => {
    bridge.toPage++;
    bridge.toPageBytes += text.length;
    void evalInPage(text);
  };
  const batched = threadBridge(inject, (flush) => setTimeout(flush, 16));
  const emit = args.get("batch") === "0" ? (message) => inject("window.receiveDorksPhoneMessage?.(" + JSON.stringify(message) + ");true;") : (message) => batched.send(message);
  const warmed = new Map();
  const get = (url, headers) => fetch(url, { headers: { ...headers, authorization: "Bearer bench" } });
  const prefetch = (id) => {
    const dork = mock.url + "/api/dorks/" + id;
    for (const url of [dork, `${dork}/events?limit=${INITIAL_THREAD_PAGE_SIZE}`])
      warmed.set(
        url,
        sleep(RTT).then(() => get(url)),
      );
  };
  const active = new Map();
  async function run(req) {
    const abort = new AbortController();
    active.set(req.id, abort);
    try {
      const warm = req.method === "GET" && !req.headers.accept && warmed.get(req.url);
      warmed.delete(req.url);
      const sse = req.headers.accept === "text/event-stream";
      if (!warm && !sse) await sleep(RTT);
      const res = warm ? await warm : await fetch(req.url, { method: req.method, headers: { ...req.headers, authorization: "Bearer bench" }, body: req.body, signal: abort.signal });
      emit({ kind: "head", id: req.id, status: res.status, contentType: res.headers.get("content-type") ?? undefined });
      if (sse && res.body) {
        const reader = res.body.getReader();
        const dec = new TextDecoder();
        for (;;) {
          const { value, done } = await reader.read();
          const text = dec.decode(value, { stream: !done });
          if (text) emit({ kind: "chunk", id: req.id, text });
          if (done) break;
        }
      } else {
        const text = await res.text();
        if (text) emit({ kind: "chunk", id: req.id, text });
      }
      emit({ kind: "end", id: req.id });
    } catch {
      if (active.has(req.id)) emit({ kind: "error", id: req.id });
    } finally {
      active.delete(req.id);
    }
  }
  listeners.add(async (msg) => {
    if (msg.sessionId !== sessionId || msg.method !== "Runtime.bindingCalled" || msg.params.name !== "__host") return;
    const data = msg.params.payload;
    bridge.toHost++;
    bridge.toHostBytes += data.length;
    const m = JSON.parse(data);
    switch (m.kind) {
      case "ready":
        emit({ kind: "session", id: session });
        emit({ kind: "appearance", value: "light" });
        emit({ kind: "insets", value: config.insets });
        emit({ kind: "active", value: true });
        break;
      case "module": {
        const chunk = threadModule(m.name);
        batched.flush();
        inject("window.__dorksModule?.(" + JSON.stringify(m.name) + "," + JSON.stringify(chunk?.[0] ?? null) + "," + !!chunk?.[1] + ");true;");
        break;
      }
      case "fetch":
        void run(m);
        break;
      case "cancel":
        active.get(m.id)?.abort();
        active.delete(m.id);
        break;
    }
  });
  await s("Runtime.enable");
  await s("Page.enable");
  await s("Performance.enable", { timeDomain: "timeTicks" });
  await s("Runtime.addBinding", { name: "__host" });
  await s("Emulation.setDeviceMetricsOverride", { width: 393, height: 852, deviceScaleFactor: 3, mobile: true });
  await s("Emulation.setCPUThrottlingRate", { rate: CPU });
  await s("Page.addScriptToEvaluateOnNewDocument", {
    source:
      "window.__DORKS_PHONE__=" +
      JSON.stringify(config) +
      ";window.ReactNativeWebView={postMessage:(d)=>__host(d)};" +
      // Instrumentation: first message drawn, long tasks, React commits (a devtools hook stub that only counts).
      "(()=>{const b=window.__bench={visible:0,messages:0,long:0,longCount:0,commits:0,frames:[]};" +
      "new PerformanceObserver((l)=>{for(const e of l.getEntries()){b.long+=e.duration;b.longCount++}}).observe({type:'longtask',buffered:true});" +
      "window.__REACT_DEVTOOLS_GLOBAL_HOOK__={supportsFiber:true,renderers:new Map(),inject(){return 1},onCommitFiberRoot(){b.commits++},onCommitFiberUnmount(){},onPostCommitFiberRoot(){},checkDCE(){}};" +
      "const mo=new MutationObserver(()=>{if(!b.visible&&document.querySelector('[data-message-id]')){b.visible=performance.now();}});" +
      "document.addEventListener('DOMContentLoaded',()=>mo.observe(document.body,{childList:true,subtree:true}));})();",
  });
  prefetch(session);
  const t0 = Date.now();
  await s("Page.navigate", { url: docUrl });
  for (;;) {
    const r = await s("Runtime.evaluate", { expression: "window.__bench?.visible", returnByValue: true }).catch(() => undefined);
    if (r?.result?.value) break;
    if (Date.now() - t0 > 30000) throw new Error("the thread never drew a message");
    await sleep(25);
  }
  const value = async (expr) => (await s("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true })).result.value;
  const nav = await value(
    "(()=>{const n=performance.getEntriesByType('navigation')[0];const fcp=performance.getEntriesByName('first-contentful-paint')[0];return {dcl:n.domContentLoadedEventEnd,fcp:fcp?.startTime,visible:window.__bench.visible}})()",
  );
  const metrics = async () => Object.fromEntries((await s("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]));
  const close = async () => {
    for (const a of active.values()) a.abort();
    await send("Target.closeTarget", { targetId }).catch(() => {});
    await send("Target.disposeBrowserContext", { browserContextId }).catch(() => {});
  };
  return { s, value, nav, bridge, metrics, close, emit };
}

const delta = (a, b) => Object.fromEntries(Object.keys(b).map((k) => [k, b[k] - (a[k] ?? 0)]));
const ms = (sec) => Math.round(sec * 1000);

async function scenarioOpen() {
  const tracingOpen = args.get("trace-open");
  const openEvents = [];
  let openDone;
  if (tracingOpen) {
    openDone = new Promise((resolve) => {
      const l = (msg) => {
        if (msg.method === "Tracing.dataCollected") openEvents.push(...msg.params.value);
        if (msg.method === "Tracing.tracingComplete") {
          listeners.delete(l);
          resolve();
        }
      };
      listeners.add(l);
    });
    await send("Tracing.start", { categories: "devtools.timeline,v8.execute,disabled-by-default-devtools.timeline", transferMode: "ReportEvents" });
  }
  const t = await openThread({ session: long });
  if (tracingOpen) {
    await sleep(1500);
    await send("Tracing.end");
    await openDone;
    writeFileSync(tracingOpen, JSON.stringify(openEvents));
  }
  await sleep(1500);
  const m = await t.metrics();
  const out = {
    dcl: Math.round(t.nav.dcl),
    fcp: Math.round(t.nav.fcp ?? NaN),
    visible: Math.round(t.nav.visible),
    scriptMs: ms(m.ScriptDuration),
    taskMs: ms(m.TaskDuration),
    heapMB: +(m.JSHeapUsedSize / 1048576).toFixed(1),
    nodes: m.Nodes,
    bridgeToPage: t.bridge.toPage,
    bridgeToPageKB: Math.round(t.bridge.toPageBytes / 1024),
    bridgeToHost: t.bridge.toHost,
  };
  await t.close();
  return out;
}

async function scenarioScroll() {
  const t = await openThread({ session: long });
  await sleep(2000);
  await t.value("window.__bench.long=0;window.__bench.longCount=0;window.__bench.commits=0");
  // Frame times while the reader flicks up: one wheel step every 50 ms for 6 s.
  await t.value(
    "(()=>{const f=window.__bench.frames=[];let last=performance.now();const tick=(now)=>{f.push(now-last);last=now;if(!window.__bench.stopFrames)requestAnimationFrame(tick)};requestAnimationFrame(tick)})()",
  );
  const before = await t.metrics();
  const b0 = { ...t.bridge };
  if (args.has("diag"))
    await t.value(
      "(()=>{const c=window.__bench.mut={};new MutationObserver((l)=>{for(const m of l){const el=m.target;const k=m.type+':'+(m.attributeName||'')+':'+(el.getAttribute?.('data-slot')||el.tagName)+(m.attributeName==='style'?':'+el.getAttribute('style')?.slice(0,60):'');c[k]=(c[k]||0)+1}}).observe(document.documentElement,{attributes:true,childList:true,subtree:true})})()",
    );
  const traceEvents = [];
  const tracing = args.get("trace");
  let traced;
  if (tracing) {
    traced = new Promise((resolve) => {
      const l = (msg) => {
        if (msg.method === "Tracing.dataCollected") traceEvents.push(...msg.params.value);
        if (msg.method === "Tracing.tracingComplete") {
          listeners.delete(l);
          resolve();
        }
      };
      listeners.add(l);
    });
    await send("Tracing.start", {
      categories:
        tracing === "selectors"
          ? "devtools.timeline,disabled-by-default-devtools.timeline,disabled-by-default-blink.debug"
          : "devtools.timeline,disabled-by-default-devtools.timeline,disabled-by-default-devtools.timeline.invalidationTracking,disabled-by-default-devtools.timeline.stack",
      transferMode: "ReportEvents",
    });
  }
  for (let i = 0; i < Number(args.get("steps") ?? 120); i++) {
    await t.s("Input.dispatchMouseEvent", { type: "mouseWheel", x: 196, y: 420, deltaX: 0, deltaY: -600 });
    await sleep(50);
  }
  await sleep(1000);
  await t.value("window.__bench.stopFrames=true");
  if (tracing) {
    await send("Tracing.end");
    await traced;
    const out = join(tmpdir(), "bench-thread-trace-" + tracing + ".json");
    writeFileSync(out, JSON.stringify(traceEvents));
    console.log("trace:", out);
  }
  if (args.has("diag"))
    console.log(
      JSON.stringify(
        Object.entries(await t.value("window.__bench.mut"))
          .sort((a, b) => b[1] - a[1])
          .slice(0, 40),
        null,
        1,
      ),
    );
  const after = await t.metrics();
  const d = delta(before, after);
  const b = await t.value(
    "(()=>{const f=window.__bench.frames.slice(1);return {long:window.__bench.long,longCount:window.__bench.longCount,commits:window.__bench.commits,frames:f.length,slow:f.filter(x=>x>50).length,worst:Math.max(...f),drawn:document.querySelectorAll('[data-message-id]').length,nodes:document.getElementsByTagName('*').length}})()",
  );
  const out = {
    scriptMs: ms(d.ScriptDuration),
    layoutMs: ms(d.LayoutDuration),
    styleMs: ms(d.RecalcStyleDuration),
    taskMs: ms(d.TaskDuration),
    longTaskMs: Math.round(b.long),
    longTasks: b.longCount,
    framesOver50: b.slow,
    worstFrame: Math.round(b.worst),
    commits: b.commits,
    drawnMessages: b.drawn,
    domNodes: b.nodes,
    heapMB: +(after.JSHeapUsedSize / 1048576).toFixed(1),
    bridgeToPage: t.bridge.toPage - b0.toPage,
  };
  await t.close();
  return out;
}

async function scenarioStream() {
  const t = await openThread({ session: long });
  await sleep(2000);
  await t.value("window.__bench.long=0;window.__bench.longCount=0;window.__bench.commits=0");
  const before = await t.metrics();
  const b0 = { ...t.bridge };
  mock.append(long, { type: "user_message", text: "Stream something long please" });
  const answer = prose(999) + "\n\n" + code(999) + "\n\n" + prose(1000);
  const seq = mock.append(long, { type: "assistant_delta", messageId: "stream", text: answer.slice(0, 4) }).seq;
  // ~25 updates a second, a few words each, for 6 s.
  const steps = 150;
  for (let i = 1; i <= steps; i++) {
    mock.rewrite(long, seq, { text: answer.slice(0, Math.ceil((answer.length * i) / steps)) });
    await sleep(40);
  }
  mock.append(long, { type: "assistant_message", messageId: "stream", text: answer });
  await sleep(1500);
  const after = await t.metrics();
  const d = delta(before, after);
  const b = await t.value("({long:window.__bench.long,longCount:window.__bench.longCount,commits:window.__bench.commits})");
  const out = {
    scriptMs: ms(d.ScriptDuration),
    layoutMs: ms(d.LayoutDuration),
    styleMs: ms(d.RecalcStyleDuration),
    taskMs: ms(d.TaskDuration),
    longTaskMs: Math.round(b.long),
    longTasks: b.longCount,
    commits: b.commits,
    bridgeToPage: t.bridge.toPage - b0.toPage,
    bridgeToPageKB: Math.round((t.bridge.toPageBytes - b0.toPageBytes) / 1024),
    bridgeToHost: t.bridge.toHost - b0.toHost,
  };
  // Leave the long chat as it was for the next run.
  await t.close();
  return out;
}

async function scenarioSwitch() {
  const t = await openThread({ session: long });
  await sleep(1500);
  await t.value("window.__bench.long=0;window.__bench.longCount=0");
  const t0 = await t.value("performance.now()");
  t.emit({ kind: "session", id: other });
  for (let i = 0; i < 400; i++) {
    const shown = await t.value("[...document.querySelectorAll('[data-message-id]')].length>0&&document.body.innerText.includes('Hello')");
    if (shown) break;
    await sleep(10);
  }
  const t1 = await t.value("performance.now()");
  const out = { switchMs: Math.round(t1 - t0) };
  await t.close();
  return out;
}

const scenarios = { open: scenarioOpen, scroll: scenarioScroll, stream: scenarioStream, switch: scenarioSwitch };
const results = {};
try {
  for (const [name, fn] of Object.entries(scenarios)) {
    if (only && !only.includes(name)) continue;
    const runs = [];
    for (let i = 0; i < RUNS; i++) runs.push(await fn());
    results[name] = Object.fromEntries(Object.keys(runs[0]).map((k) => [k, median(runs.map((r) => r[k]))]));
    console.log(name, JSON.stringify(results[name]));
  }
  if (args.get("json")) writeFileSync(args.get("json"), JSON.stringify(results, null, 2));
} finally {
  ws.close();
  const exited = new Promise((resolve) => chrome.once("exit", resolve));
  chrome.kill();
  await exited;
  files.close();
  await mock.close();
  rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
}
process.exit(0);
