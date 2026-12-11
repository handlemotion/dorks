#!/usr/bin/env node
// A scripted worker task for measuring what Claude Code sends under Dorks' flags (docs/research/usage-limits.md), with no model and
// no usage spent: Claude Code talks to a local stand-in for the Messages API that plays a fixed task (read files, run the tests, edit,
// answer) and keeps a prompt cache the way the API does (an exact prefix match, written on a miss). Per task it reports the API calls,
// the tokens sent (estimated at 4 characters a token), how many of them a real cache would have read, written or missed, and the
// compactions Claude Code ran.
//
//   node infra/bridge/scripts/usage-bench.mjs [--pid <claude pid>] [--model m] [--effort e] [--env K=V ...] [--no-mcp] [--settings-extra '{"k":v}'] [--reads n] [--kb n]
//
// --pid copies the argv of a running bridge-started `claude` (its guidance, settings and MCP config; default: the first one found).
// --reads/--kb: how many files the task reads and how big each is, which is what grows the context (default 40 x 24 KB).
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const argv = process.argv.slice(2);
const opt = (name, d) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : d;
};
const all = (name) => argv.flatMap((a, i) => (a === name ? [argv[i + 1]] : []));
const READS = Number(opt("--reads", "40"));
const KB = Number(opt("--kb", "24"));
const tok = (s) => Math.ceil(s.length / 4);

/** The argv of a bridge-started claude, without what the bench sets itself. */
function bridgeArgs(pid) {
  if (!pid) pid = execFileSync("pgrep", ["-f", "^claude -p --input-format stream-json"], { encoding: "utf8" }).trim().split("\n")[0];
  const args = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").filter(Boolean).slice(1);
  const out = [];
  const take = {};
  for (let i = 0; i < args.length; i++) {
    if (["--resume", "--model", "--effort", "--input-format", "--output-format"].includes(args[i])) {
      take[args[i]] = args[++i];
      continue;
    }
    if (["-p", "--verbose", "--include-partial-messages"].includes(args[i])) continue;
    out.push(args[i]);
  }
  return { args: out, model: take["--model"], effort: take["--effort"] };
}

function scratchRepo() {
  const dir = mkdtempSync(join(tmpdir(), "usage-bench-"));
  const line = (i) => `export const row${i} = { id: ${i}, name: "item ${i}", price: ${(i * 37) % 100}, tags: ["a", "b", "c"], note: "lorem ipsum dolor sit amet consectetur" };\n`;
  for (let f = 0; f < READS; f++) {
    let s = "";
    for (let i = 0; s.length < KB * 1024; i++) s += line(f * 10000 + i);
    writeFileSync(join(dir, `data${f}.js`), s);
  }
  writeFileSync(join(dir, "cart.js"), "export function total(items) {\n  let sum = 0;\n  for (let i = 1; i < items.length; i++) sum += items[i].price * items[i].qty;\n  return sum;\n}\n");
  writeFileSync(
    join(dir, "test.js"),
    'import assert from "node:assert";\nimport { total } from "./cart.js";\nassert.equal(total([{ price: 2, qty: 3 }, { price: 5, qty: 1 }]), 11);\nconsole.log("ok");\n',
  );
  const git = (...a) => execFileSync("git", a, { cwd: dir, stdio: "ignore" });
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("-c", "user.name=bench", "-c", "user.email=bench@example.com", "commit", "-qm", "init");
  return dir;
}

// ---------------------------------------------------------------- the stand-in API
/** The cached prefixes, as the API keeps them: a request's serialized prefix up to each cache_control breakpoint. */
const cache = [];
const stats = { calls: 0, sideCalls: 0, sent: 0, read: 0, write: 0, uncached: 0, compactions: 0, maxContext: 0, perCall: [] };

/** The request as one string in API order (tools, system, messages), with the offsets of its cache breakpoints. */
function serialize(body) {
  let s = "";
  const marks = [];
  const add = (v) => {
    const piece = JSON.stringify({ ...v, cache_control: undefined });
    s += piece;
    if (v && typeof v === "object" && v.cache_control) marks.push(s.length);
  };
  for (const t of body.tools ?? []) add(t);
  for (const b of typeof body.system === "string" ? [{ type: "text", text: body.system }] : (body.system ?? [])) add(b);
  for (const m of body.messages ?? []) {
    s += m.role;
    for (const b of typeof m.content === "string" ? [{ type: "text", text: m.content }] : m.content) add(b);
  }
  return { s, marks };
}

function account(body, side) {
  const { s, marks } = serialize(body);
  let hit = 0;
  for (const c of cache) if (c.length > hit && s.startsWith(c)) hit = c.length;
  const lastMark = marks.length ? Math.max(...marks) : 0;
  const written = Math.max(0, lastMark - hit);
  for (const m of marks) if (m > hit) cache.push(s.slice(0, m));
  const total = tok(s);
  const r = { read: tok(s.slice(0, hit)), write: Math.max(0, tok(s.slice(0, hit + written)) - tok(s.slice(0, hit))), total };
  r.uncached = Math.max(0, total - r.read - r.write);
  stats.calls++;
  if (side) stats.sideCalls++;
  stats.sent += total;
  stats.read += r.read;
  stats.write += r.write;
  stats.uncached += r.uncached;
  stats.maxContext = Math.max(stats.maxContext, total);
  stats.perCall.push(total);
  return r;
}

const lastUser = (body) => [...(body.messages ?? [])].reverse().find((m) => m.role === "user");
const textOf = (m) => (typeof m?.content === "string" ? m.content : (m?.content ?? []).map((b) => b.text ?? "").join("\n"));
/** Claude Code's compaction request: the conversation plus an instruction to answer with a summary block only. */
const isCompaction = (body) => /create a detailed summary of the conv|Respond with TEXT ONLY/i.test(textOf(lastUser(body)));
const step = (body) => (body.messages ?? []).filter((m) => m.role === "assistant").length;

/** What the scripted model does next: read the files one by one, run the tests, fix, rerun, commit, answer. */
function nextAction(body) {
  const tools = (body.tools ?? []).map((t) => t.name);
  const text = textOf(lastUser(body));
  // Compaction and other side requests: a summary or a short text.
  if (isCompaction(body))
    return { text: "<summary>The task: read every data file, then fix cart.js, rerun the tests and commit on fix-cart. Done so far: the data files listed in the transcript were read.</summary>" };
  if (!tools.includes("Bash")) return { text: "ok" };
  // Progress is kept here, not read back from the conversation: after a compaction the transcript no longer lists every step.
  const has = (c) => issued.has(c);
  // --followup: an output Claude Code saved to a file (over BASH_MAX_OUTPUT_LENGTH) is read again in part, as an agent reads a log's end.
  const saved = argv.includes("--followup") && /Full output saved to: (\S+)/.exec(JSON.stringify(lastUser(body)?.content ?? ""))?.[1];
  if (saved && !has(`tail -c 3000 ${saved}`)) return { bash: `tail -c 3000 ${saved}` };
  for (let f = 0; f < READS; f++) if (!has(`cat data${f}.js`)) return { bash: `cat data${f}.js` };
  if (!has("node test.js")) return { bash: "node test.js" };
  if (!has("sed -i 's/let i = 1/let i = 0/' cart.js")) return { bash: "sed -i 's/let i = 1/let i = 0/' cart.js" };
  if (!has("node test.js && git checkout -qb fix-cart && git commit -qam 'Fix total' && echo committed"))
    return { bash: "node test.js && git checkout -qb fix-cart && git commit -qam 'Fix total' && echo committed" };
  return { text: "Fixed the off-by-one in total(); tests pass; committed on fix-cart." };
}

const issued = new Set();

function sse(res, model, usage, action) {
  if (action.bash) issued.add(action.bash);
  const ev = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  res.writeHead(200, { "content-type": "text/event-stream" });
  const id = "msg_" + Math.random().toString(36).slice(2);
  ev("message_start", {
    message: {
      id,
      type: "message",
      role: "assistant",
      model,
      content: [],
      stop_reason: null,
      usage: { input_tokens: usage.uncached, cache_read_input_tokens: usage.read, cache_creation_input_tokens: usage.write, output_tokens: 1 },
    },
  });
  if (action.bash) {
    const input = JSON.stringify({ command: action.bash, description: "bench step" });
    ev("content_block_start", { index: 0, content_block: { type: "tool_use", id: "toolu_" + Math.random().toString(36).slice(2), name: "Bash", input: {} } });
    ev("content_block_delta", { index: 0, delta: { type: "input_json_delta", partial_json: input } });
  } else {
    ev("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
    ev("content_block_delta", { index: 0, delta: { type: "text_delta", text: action.text } });
  }
  ev("content_block_stop", { index: 0 });
  ev("message_delta", {
    delta: { stop_reason: action.bash ? "tool_use" : "end_turn", stop_sequence: null },
    usage: { input_tokens: usage.uncached, cache_read_input_tokens: usage.read, cache_creation_input_tokens: usage.write, output_tokens: 40 },
  });
  ev("message_stop", {});
  res.end();
}

const server = createServer((req, res) => {
  let raw = "";
  req.on("data", (d) => (raw += d));
  req.on("end", () => {
    const path = req.url.split("?")[0];
    let body = {};
    try {
      body = JSON.parse(raw || "{}");
    } catch {}
    if (path.endsWith("/count_tokens")) return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ input_tokens: tok(raw) }));
    if (!path.endsWith("/v1/messages")) return res.writeHead(404).end("{}");
    const action = nextAction(body);
    const side = !(body.tools ?? []).some((t) => t.name === "Bash");
    if (isCompaction(body)) stats.compactions++;
    if (side) (stats.sideHeads ??= []).push(textOf(lastUser(body)).slice(0, 160));
    const usage = account(body, side);
    if (opt("--dump") && stats.calls === Number(opt("--dump-at", "1"))) writeFileSync(opt("--dump"), JSON.stringify(body));
    if (body.stream === false) {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(
        JSON.stringify({
          id: "msg_x",
          type: "message",
          role: "assistant",
          model: body.model,
          content: [{ type: "text", text: action.text ?? "ok" }],
          stop_reason: "end_turn",
          usage: { input_tokens: usage.uncached, cache_read_input_tokens: usage.read, cache_creation_input_tokens: usage.write, output_tokens: 10 },
        }),
      );
    }
    sse(res, body.model, usage, action);
  });
});

async function run() {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  const base = bridgeArgs(opt("--pid"));
  const dir = scratchRepo();
  const model = opt("--model", base.model);
  const effort = opt("--effort", base.effort);
  let args = [...base.args];
  if (argv.includes("--no-mcp")) {
    const i = args.indexOf("--mcp-config");
    if (i >= 0) args.splice(i, 2);
  }
  // --settings-extra '{"k":v}': the same run with these keys merged into the bridge's --settings file (a copy; the bridge's stays).
  const extra = opt("--settings-extra");
  if (extra) {
    const i = args.indexOf("--settings");
    const merged = { ...(i >= 0 ? JSON.parse(readFileSync(args[i + 1], "utf8")) : {}), ...JSON.parse(extra) };
    const path = join(dir, ".bench-settings.json");
    writeFileSync(path, JSON.stringify(merged));
    if (i >= 0) args[i + 1] = path;
    else args.push("--settings", path);
  }
  args = ["-p", "--output-format", "json", ...args, ...(model ? ["--model", model] : []), ...(effort ? ["--effort", effort] : [])];
  // --bridge-env <module>: start Claude Code with the env the bridge gives its agents (childEnv of a bundled src/claude.ts).
  const bridgeEnv = opt("--bridge-env") ? (await import(resolve(opt("--bridge-env")))).childEnv(process.env, {}) : process.env;
  const env = {
    ...bridgeEnv,
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`,
    ANTHROPIC_API_KEY: "sk-ant-bench",
    DORKS_SOCK: "/nonexistent/dorks.sock",
    DISABLE_TELEMETRY: "1",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  };
  delete env.CLAUDECODE;
  delete env.CLAUDE_CODE_OAUTH_TOKEN;
  for (const kv of all("--env")) {
    const [k, ...v] = kv.split("=");
    env[k] = v.join("=");
  }
  const out = await new Promise((resolve) => {
    const child = spawn("claude", args, { cwd: dir, env, stdio: ["pipe", "pipe", "pipe"] });
    let o = "";
    child.stdout.on("data", (d) => (o += d));
    child.stderr.on("data", (d) => (o += d));
    child.stdin.end("The tests fail (node test.js). Read every data file first, then fix cart.js, rerun the tests and commit on a new branch fix-cart.");
    const timer = setTimeout(() => child.kill("SIGKILL"), 15 * 60_000);
    child.on("close", () => (clearTimeout(timer), resolve(o)));
  });
  server.close();
  let result = null;
  try {
    result = JSON.parse(out.trim().split("\n").pop());
  } catch {}
  let testsPass = false;
  try {
    execFileSync("node", ["test.js"], { cwd: dir, stdio: "ignore" });
    testsPass = true;
  } catch {}
  const firstCall = stats.perCall.find((_, i) => i === 0);
  console.log(
    JSON.stringify(
      {
        env: all("--env"),
        model,
        apiCalls: stats.calls,
        sideCalls: stats.sideCalls,
        compactions: stats.compactions,
        firstCallTokens: firstCall,
        maxContextTokens: stats.maxContext,
        tokensSent: stats.sent,
        cacheRead: stats.read,
        cacheWrite: stats.write,
        uncached: stats.uncached,
        cacheHitRate: +(stats.read / Math.max(1, stats.sent)).toFixed(3),
        // What the task weighs on a plan that bills like the API on Opus 5.5 (read 0.05x, 1h write 2x, input 1x), in input tokens.
        weighted: Math.round(stats.read * 0.05 + stats.write * 2 + stats.uncached),
        testsPass,
        series: argv.includes("--series") ? stats.perCall : undefined,
        sideHeads: argv.includes("--series") ? stats.sideHeads : undefined,
        result: result ? { subtype: result.subtype, is_error: result.is_error, turns: result.num_turns } : out.slice(-500),
      },
      null,
      2,
    ),
  );
}
await run();
