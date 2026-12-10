// Drives the spike against `pnpm dev`: chat, delegate, worker report, steer, a crash mid-run, and the three tiers of tools
// (a web search and fetch, a script, a box that wakes on first use and sleeps again).
// Usage: node scripts/smoke.mjs [base URL, default http://127.0.0.1:8799]
const base = process.argv[2] ?? "http://127.0.0.1:8799";
const run = crypto.randomUUID().slice(0, 8);
const post = (path, body) => fetch(base + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json());
const state = (dork) => fetch(`${base}/dorks/${dork}`).then((r) => r.json());
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function settle(dork, until, timeoutMs = 90_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const s = await state(dork);
    if (s.pending.length === 0 && until(s)) return { s, ms: Date.now() - start };
    await sleep(250);
  }
  throw new Error(`${dork} did not settle in ${timeoutMs} ms`);
}

function check(name, ok, detail) {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
  if (!ok) process.exitCode = 1;
}

const a = `chat-${run}`;
const hi = await post(`/dorks/${a}/messages`, { text: "hi there" });
let r = await settle(a, (s) => s.chat.length >= 1);
check("chat: free text is one message", r.s.chat.length === 1 && r.s.chat[0].text === "Got it: hi there", `durable in ${hi.durableMs} ms, answered in ${r.ms} ms`);

await post(`/dorks/${a}/messages`, { text: "fix the login redirect bug" });
r = await settle(a, (s) => s.workers.length === 1);
check("delegate: one ack with dork_create, the tool round after it silent", r.s.chat.length === 2 && r.s.chat[1].text === "On it.", `${r.ms} ms`);

await post(`/dorks/${a}/report`, { worker: r.s.workers[0].id, text: "PR #900 fixes the redirect." });
r = await settle(a, (s) => s.chat.length >= 4);
check(
  "report: a worker's report wakes the dork as its own entry kind; --- splits its reply",
  r.s.transcript.some((e) => e.kind === "dorks.crew_report") && r.s.chat[2].text.startsWith("Done:") && r.s.chat[3].text === "Want me to merge it?",
  `${r.ms} ms`,
);

const long = "please read this carefully " + "lorem ipsum dolor sit amet ".repeat(100);
const b = `steer-${run}`;
await post(`/dorks/${b}/messages`, { text: long });
await sleep(1500);
await post(`/dorks/${b}/messages`, { text: "actually, also fix the footer", whenBusy: "steer" });
r = await settle(b, (s) => s.workers.length === 1);
check("steer: a message sent mid-run joins it after the tool round", r.s.chat.length === 2, `${r.ms} ms`);

const c = `crash-${run}`;
const started = Date.now();
await post(`/dorks/${c}/messages`, { text: long });
await sleep(2000);
await post(`/dorks/${c}/crash`, {});
r = await settle(c, (s) => s.chat.length >= 1);
check("crash: the run resumes after the object dies, and says it once", r.s.chat.length === 1, `${Date.now() - started} ms in all`);

// Tier 1: lookups and quick checks run inside the object, and never wake the box.
const t1 = `tier1-${run}`;
await post(`/dorks/${t1}/messages`, { text: "search for how the pi brain picks tools" });
r = await settle(t1, (s) => s.chat.length >= 1);
check(
  "tier 1: a search chains into a fetch and one answer, no box",
  r.s.chat.length === 1 && r.s.chat[0].text.startsWith("Pi brain docs: ") && r.s.calls.map((c) => c.tool).join() === "web_search,web_fetch" && r.s.tools.box.wakes === 0,
  `${r.ms} ms, box wakes ${r.s.tools.box.wakes}`,
);

await post(`/dorks/${t1}/messages`, { text: "fetch https://docs.example.test/pi-brain" });
r = await settle(t1, (s) => s.chat.length >= 2);
check("tier 1: a fetch of one URL", r.s.chat[1].text.startsWith("Pi brain docs: ") && r.s.calls.at(-1).tool === "web_fetch", `${r.ms} ms`);

await post(`/dorks/${t1}/messages`, { text: "compute 6 times 7" });
r = await settle(t1, (s) => s.chat.length >= 3);
check("tier 1: a script in the code sandbox", r.s.chat[2].text === "It comes to 42." && r.s.calls.at(-1).tool === "codemode" && r.s.tools.box.wakes === 0, `${r.ms} ms`);

// Tier 2: the box wakes on first use, stays up for its idle time, then sleeps; its files stay.
const t2 = `box-${run}`;
await post(`/dorks/${t2}/messages`, { text: "hi there" });
r = await settle(t2, (s) => s.chat.length >= 1);
check("tier 2: a turn without box tools leaves the box asleep", r.s.tools.box.wakes === 0 && !r.s.tools.box.awake);

await post(`/dorks/${t2}/messages`, { text: "save a note in the box: ship the three tiers" });
r = await settle(t2, (s) => s.chat.length >= 2);
check(
  "tier 2: write and bash wake the box once and run in it",
  r.s.chat[1].text === "Saved. The box says: ship the three tiers 1 note.txt" && r.s.tools.box.wakes === 1 && r.s.tools.box.awake && r.s.calls.map((c) => c.tool).join() === "write,bash",
  `${r.ms} ms including a ${r.s.tools.box.lastWakeMs} ms simulated wake`,
);

await post(`/dorks/${t2}/messages`, { text: "read the note in the box" });
r = await settle(t2, (s) => s.chat.length >= 3);
check("tier 2: a box that is up answers without waking again", r.s.chat[2].text === "In the box: ship the three tiers" && r.s.tools.box.wakes === 1, `${r.ms} ms`);

await sleep(r.s.tools.box.idleMs + 500);
check("tier 2: the box sleeps after its idle time", !(await state(t2)).tools.box.awake);

await post(`/dorks/${t2}/messages`, { text: "read the note in the box" });
r = await settle(t2, (s) => s.chat.length >= 4);
check("tier 2: the next box call wakes it and its file is still there", r.s.chat[3].text === "In the box: ship the three tiers" && r.s.tools.box.wakes === 2, `${r.ms} ms`);

// A turn aborted while the box wakes must not touch it: the write below is never made.
const t3 = `abort-${run}`;
await post(`/dorks/${t3}/messages`, { text: "save a note in the box: never written" });
for (let i = 0; i < 100 && !(await state(t3)).tools.box.waking; i++) await sleep(20);
const waking = (await state(t3)).tools.box.waking;
await post(`/dorks/${t3}/abort`, {});
await sleep(1500); // the fake wake takes 800 ms and does not cancel
await post(`/dorks/${t3}/messages`, { text: "read the note in the box" });
r = await settle(t3, (s) => s.chat.length >= 1);
check(
  "tier 2: an abort during the box wake leaves the box untouched",
  waking && r.s.chat.at(-1).text.startsWith("That failed:"),
  `aborted while waking: ${waking}; then: ${r.s.chat.at(-1).text.slice(0, 80)}`,
);
