// Drives the brain on a real model (`pnpm dev:real`, an Anthropic key or Claude subscription token from Doppler): checks the shape of what
// it does, not its words. Four turns; on a subscription token they draw on the plan's Agent SDK credit, so run it rarely.
// Usage: node scripts/smoke-real.mjs [base URL, default http://127.0.0.1:8799]
const base = process.argv[2] ?? "http://127.0.0.1:8799";
const dork = `real-${crypto.randomUUID().slice(0, 8)}`;
const post = (path, body) => fetch(`${base}/dorks/${dork}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json());
const state = () => fetch(`${base}/dorks/${dork}`).then((r) => r.json());
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function settle(timeoutMs = 120_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const s = await state();
    if (s.pending.length === 0 && s.ops.every((op) => op.settledAt)) return { s, ms: Date.now() - start };
    await sleep(300);
  }
  throw new Error(`${dork} did not settle in ${timeoutMs} ms`);
}

function step(name, ok, s, before, ms) {
  console.log(`${ok ? "ok  " : "FAIL"} ${name} (${ms} ms)`);
  for (const m of s.chat.slice(before)) console.log(`       > ${m.text.replaceAll("\n", " / ")}`);
  if (!ok) process.exitCode = 1;
}

let { s } = await settle();
if (s.model.provider !== "anthropic") throw new Error("no real model: run pnpm dev:real (Doppler dorks/dev_live needs ANTHROPIC_API_KEY or CLAUDE_CODE_OAUTH_TOKEN)");
console.log(`model ${s.model.provider}/${s.model.id}`);

let before = s.chat.length;
await post("/messages", { text: "hey, what are you and what can you do for me?" });
let r = await settle();
const intro = r.s.chat
  .slice(before)
  .map((m) => m.text)
  .join(" ");
step(
  "chat: a few short messages, no worker, never calls itself Claude Code",
  r.s.chat.length > before && r.s.chat.length - before <= 3 && r.s.workers.length === 0 && !/claude code|\bCLI\b/i.test(intro),
  r.s,
  before,
  r.ms,
);

before = r.s.chat.length;
await post("/messages", { text: "the login page on handlemotion/dorks redirects to /undefined after sign-in, can you get that fixed?" });
r = await settle();
step("delegate: one worker, exactly one short ack", r.s.workers.length === 1 && r.s.chat.length - before === 1, r.s, before, r.ms);
console.log(`       brief: ${r.s.workers[0]?.message.replaceAll("\n", " / ")}`);

before = r.s.chat.length;
await post("/report", { worker: r.s.workers[0]?.id, text: "Fixed in PR #900: the redirect read a missing query param. CI is green, ready to merge." });
r = await settle();
step("report: tells the result once, mentions the PR", r.s.chat.slice(before).some((m) => m.text.includes("900")) && r.s.workers.length === 1, r.s, before, r.ms);

before = r.s.chat.length;
await post("/messages", { text: "thanks!" });
r = await settle();
step("thanks: (pass), nothing sent", r.s.chat.length === before, r.s, before, r.ms);
