// Drives the spike against `pnpm dev`: chat, delegate, worker report, steer, and a crash mid-run.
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
