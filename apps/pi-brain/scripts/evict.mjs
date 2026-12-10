// Measures a deployed brain across evictions: a warm turn, turns after idle gaps (a new `instance.id` means the object was evicted
// and started again), and a crash mid-run that the object's alarm resumes. Scripted model only: no model calls.
// Usage: node scripts/evict.mjs <base URL> [idle gaps in seconds, default 30,120,300,600]
const base = process.argv[2];
if (!base) throw new Error("usage: node scripts/evict.mjs <base URL> [gaps]");
const gaps = (process.argv[3] ?? "30,120,300,600").split(",").map(Number);
const dork = `evict-${crypto.randomUUID().slice(0, 8)}`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const timed = async (fn) => {
  const start = performance.now();
  const value = await fn();
  return { value, ms: Math.round(performance.now() - start) };
};
const get = () => timed(() => fetch(`${base}/dorks/${dork}`).then((r) => r.json()));
const post = (path, body) => timed(() => fetch(`${base}/dorks/${dork}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json()));

async function settle(timeoutMs = 180_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const { value: s } = await get();
    if (s.pending.length === 0 && s.ops.every((op) => op.settledAt)) return { s, ms: Date.now() - start };
    await sleep(200);
  }
  throw new Error("did not settle");
}

/** One turn: the POST's round trip, the server's time to make it durable, and the time until the answer is in. */
async function turn(label, text) {
  const before = (await get()).value.instance;
  const sent = await post("/messages", { text });
  const { s, ms } = await settle();
  const after = s.instance;
  console.log(JSON.stringify({ label, post_ms: sent.ms, durable_ms: sent.value.durableMs, answered_ms: ms, instance_before: before.id, instance_after: after.id, chat: s.chat.length }));
}

console.log(JSON.stringify({ base, dork, gaps }));
await turn("first", "hi");
await turn("warm", "hi again");
for (const gap of gaps) {
  await sleep(gap * 1000);
  const probe = await get(); // the first request after the gap: its time includes any cold start
  console.log(
    JSON.stringify({ label: `after ${gap}s idle: first GET`, get_ms: probe.ms, instance: probe.value.instance.id, uptime_s: Math.round((Date.now() - probe.value.instance.startedAt) / 1000) }),
  );
  await turn(`after ${gap}s idle`, `hello after ${gap}s`);
}

const long = "please read this carefully " + "lorem ipsum dolor sit amet ".repeat(100);
const start = Date.now();
const before = (await get()).value.instance.id;
await post("/messages", { text: long });
await sleep(2000);
await post("/crash", {});
const { s } = await settle();
console.log(
  JSON.stringify({ label: "crash 2 s into an 18 s run", total_ms: Date.now() - start, instance_before: before, instance_after: s.instance.id, chat: s.chat.length, last: s.ops.at(-1)?.status }),
);
