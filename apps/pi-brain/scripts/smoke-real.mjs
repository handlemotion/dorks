// Drives the brain on a real model (`pnpm dev:real`, an Anthropic key or Claude subscription token from Doppler): checks the shape of what
// it does, not its words: which tier of tools it reaches for (knowledge, web lookup, its own box, a worker). Seven turns; on a subscription token they draw on the plan's Agent SDK credit, so run it rarely.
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

// The tools a turn called, from the calls the brain recorded since `from`. The web tools here answer from fixed pages (BRAIN_WEB=fake).
const used = (s, from) => s.calls.slice(from).map((c) => c.tool);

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
let calls = r.s.calls.length;
await post("/messages", { text: "what is the capital of France?" });
r = await settle();
step("tier 0: answers from knowledge, no tool, no box", r.s.calls.length === calls && r.s.chat.length > before && r.s.tools.box.wakes === 0, r.s, before, r.ms);

before = r.s.chat.length;
calls = r.s.calls.length;
await post("/messages", { text: "search the web for the Pi agent harness docs and tell me what the first result says" });
r = await settle();
console.log(`       tools: ${used(r.s, calls).join(", ")}`);
step(
  "tier 1: looks it up with a web tool, no box, no worker",
  used(r.s, calls).some((t) => t === "web_search" || t === "web_fetch") &&
    used(r.s, calls).every((t) => ["web_search", "web_fetch", "codemode", "browser"].includes(t)) &&
    r.s.tools.box.wakes === 0 &&
    r.s.workers.length === 0,
  r.s,
  before,
  r.ms,
);

before = r.s.chat.length;
calls = r.s.calls.length;
await post("/messages", { text: "in your box, write the line 'ship the three tiers' to note.txt and tell me how many lines the file has" });
r = await settle();
console.log(`       tools: ${used(r.s, calls).join(", ")}; box wakes ${r.s.tools.box.wakes}`);
step(
  "tier 2: uses its box for the file, wakes it, starts no worker",
  used(r.s, calls).some((t) => ["write", "bash", "edit"].includes(t)) && r.s.tools.box.wakes >= 1 && r.s.workers.length === 0,
  r.s,
  before,
  r.ms,
);

before = r.s.chat.length;
await post("/messages", { text: "the login page on handlemotion/dorks redirects to /undefined after sign-in, can you get that fixed?" });
r = await settle();
step("tier 3: delegate: one worker, exactly one short ack", r.s.workers.length === 1 && r.s.chat.length - before === 1, r.s, before, r.ms);
console.log(`       brief: ${r.s.workers[0]?.message.replaceAll("\n", " / ")}`);

before = r.s.chat.length;
await post("/report", { worker: r.s.workers[0]?.id, text: "Fixed in PR #900: the redirect read a missing query param. CI is green, ready to merge." });
r = await settle();
step("report: tells the result once, mentions the PR", r.s.chat.slice(before).some((m) => m.text.includes("900")) && r.s.workers.length === 1, r.s, before, r.ms);

before = r.s.chat.length;
await post("/messages", { text: "thanks!" });
r = await settle();
step("thanks: (pass), nothing sent", r.s.chat.length === before, r.s, before, r.ms);
