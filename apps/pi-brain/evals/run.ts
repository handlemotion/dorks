/**
 * The dork brain's evals: each case in cases.ts goes through Pi's real Harness (in memory) with the brain's real prompt
 * (src/prompt.ts) and the brain's tools (dork_create, web_search and web_fetch on fixed pages, read/write/edit/bash), then its
 * checks (checks.ts) score the turn. Prints a table and exits 1 on any failure.
 *
 * The model is live when an Anthropic credential is in the environment (ANTHROPIC_API_KEY, ANTHROPIC_OAUTH_TOKEN or
 * CLAUDE_CODE_OAUTH_TOKEN, as the Worker reads them; `pnpm eval:live` takes them from Doppler), else the scripted faux model, which
 * answers each case with its good reply: that run checks the suite, not the prompt.
 *
 * Usage: node evals/run.ts [--scripted] [--judge] [--model <id>] [--only <id,id>] [--verbose]
 */
import { createModels } from "@earendil-works/pi-ai/models";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createRegistry, Harness, MemoryStorage, type EntryRecord, type ToolRegistration } from "@earendil-works/pi-durable";
import { CodingTools } from "@earendil-works/pi-durable/tools";
import { obj, str } from "@earendil-works/pi-schema";
import { webFetchTool } from "agents/webfetch/pi";
import { webSearchTool } from "agents/websearch/pi";
import type { WebFetchSource } from "agents/webfetch";
import type { WebSearchSource } from "agents/websearch";
import { DEFAULT_BRAIN_MODEL } from "@dorks/shared/claudeModels";
import * as prompt from "../src/prompt.ts";
import { CASES, DORK_NAME, type Case, type Scripted } from "./cases.ts";
import { check, splitMessage, type Call, type Result, type Step, type Turn } from "./checks.ts";

const ctx = BACKGROUND_CONTEXT;
const argv = process.argv.slice(2);
const flag = (name: string) => argv.includes("--" + name);
const option = (name: string) => {
  const i = argv.indexOf("--" + name);
  return i >= 0 ? argv[i + 1] : undefined;
};

/** The one Anthropic credential, in the Worker's order (src/index.ts anthropicCredential): a key first, then a subscription token. */
function credential(): { name: "ANTHROPIC_API_KEY" | "ANTHROPIC_OAUTH_TOKEN"; value: string; source: string } | null {
  const e = process.env;
  if (e.ANTHROPIC_API_KEY) return { name: "ANTHROPIC_API_KEY", value: e.ANTHROPIC_API_KEY, source: "ANTHROPIC_API_KEY" };
  if (e.ANTHROPIC_OAUTH_TOKEN) return { name: "ANTHROPIC_OAUTH_TOKEN", value: e.ANTHROPIC_OAUTH_TOKEN, source: "ANTHROPIC_OAUTH_TOKEN" };
  if (e.CLAUDE_CODE_OAUTH_TOKEN) return { name: "ANTHROPIC_OAUTH_TOKEN", value: e.CLAUDE_CODE_OAUTH_TOKEN, source: "CLAUDE_CODE_OAUTH_TOKEN" };
  return null;
}

const cred = flag("scripted") ? null : credential();
const live = cred !== null;
const modelId = option("model") ?? process.env.BRAIN_MODEL ?? DEFAULT_BRAIN_MODEL;
const judging = flag("judge") && live;

/** The prompt as the brain renders it: a `brainPrompt(name)` builder when src/prompt.ts has one, else BRAIN_PROMPT. */
const builder = (prompt as Record<string, unknown>).brainPrompt;
const named = typeof builder === "function";
const SYSTEM: string = named ? (builder as (name: string) => string)(DORK_NAME) : prompt.BRAIN_PROMPT;

function liveModels() {
  const env = async (name: string) => (cred && name === cred.name ? cred.value : undefined);
  const models = createModels({ authContext: { env, fileExists: async () => false } });
  models.setProvider(anthropicProvider());
  return models;
}

// The web tools answer from fixed pages, as the Worker's BRAIN_WEB=fake does (src/tier1.ts), with a page the lookup case needs.
const PAGES: Record<string, { title: string; body: string }> = {
  "https://nodejs.org/en/about/previous-releases": {
    title: "Node.js Releases",
    body: "Node.js 24.12.0 (Krypton) is the Active LTS release. Node.js 25.4.0 is the Current release. Production applications should only use Active LTS or Maintenance LTS releases.",
  },
};
const fetchSource: WebFetchSource = {
  async fetch({ url }) {
    const page = PAGES[url] ?? { title: "Stand-in page", body: "No fixture for " + url + "." };
    const content = "# " + page.title + "\n\n" + page.body + "\n";
    const headers = { "content-type": "text/markdown" };
    return {
      url,
      finalUrl: url,
      status: 200,
      contentType: "text/markdown",
      via: "markdown-negotiated",
      content,
      totalChars: content.length,
      title: page.title,
      headers,
      bytes: content.length,
      redirects: [],
    };
  },
};
const searchSource: WebSearchSource = {
  async search({ query }) {
    return {
      items: [
        { url: "https://nodejs.org/en/about/previous-releases", title: "Node.js Releases", description: "Node.js 24.12.0 is the Active LTS; 25.4.0 is Current." },
        { url: "https://example.test/other", title: "Another page", description: "A second result for " + query + "." },
      ],
      metadata: { query, requestId: "eval", latencyMs: 0 },
    };
  },
};

/** dork_create as the Worker registers it (src/index.ts), starting no one: every worker is w_1. */
const dorkCreate: ToolRegistration = {
  name: "dork_create",
  description: "Hand a coding task to a new worker. Returns at once; its report arrives later as a message.",
  parameters: obj({ message: str(), title: str() }),
  replay: "safe",
  execute: async () => ({ output: [{ type: "text", text: "worker w_1 started" }] }),
};

/** The faux model's answer to a request: the case's scripted message for this user message and this step of its turn. */
function scriptedReply(c: Case, messages: readonly { role: string }[]) {
  const asked = messages.filter((m) => m.role === "user").length;
  const lastUser = messages.map((m) => m.role).lastIndexOf("user");
  const step = messages.slice(lastUser + 1).filter((m) => m.role === "assistant").length;
  const s: Scripted = c.scripted[asked - 1]?.[step] ?? { text: "(pass)" };
  const content = [...(s.text ? [fauxText(s.text)] : []), ...(s.call ? [fauxToolCall(s.call[0], s.call[1])] : [])];
  return fauxAssistantMessage(content, { stopReason: s.call ? "toolUse" : "stop" });
}

function stepsOf(entries: readonly EntryRecord[]): { steps: Step[]; error?: string } {
  const steps: Step[] = [];
  let error: string | undefined;
  for (const entry of entries) {
    const m = entry.kind === "pi.assistant" ? entry.model?.[0] : undefined;
    if (!m || m.role !== "assistant") continue;
    if (m.stopReason === "error" || m.stopReason === "aborted") error = m.errorMessage ?? m.stopReason;
    const text = m.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
    const calls: Call[] = m.content.flatMap((b) => (b.type === "toolCall" ? [{ name: b.name, args: b.arguments as Record<string, unknown> }] : []));
    steps.push({ text, calls });
  }
  return { steps, error };
}

/** Sends the case's messages one at a time and returns the turn of the last one. */
async function play(c: Case): Promise<Turn> {
  const faux = fauxProvider({ provider: "scripted", models: [{ id: "scripted-brain" }] });
  faux.setResponses(Array.from({ length: 50 }, () => (context: { messages: readonly { role: string }[] }) => scriptedReply(c, context.messages)));
  const models = live ? liveModels() : createModels();
  if (!live) models.setProvider(faux.provider);
  const registry = createRegistry();
  registry.install({ name: "dork", sections: [{ key: "preamble", tag: false, render: () => SYSTEM }], tools: [dorkCreate] });
  registry.install({ name: "web", tools: [webFetchTool({ source: fetchSource }) as ToolRegistration, webSearchTool({ source: searchSource }) as ToolRegistration] });
  registry.install(CodingTools);
  const harness = await Harness.open(new MemoryStorage(), { models, registry }, ctx);
  try {
    const model = live ? { provider: "anthropic", modelId } : { provider: "scripted", modelId: "scripted-brain" };
    const root = await harness.root(ctx, { agent: { model, maxTurns: 6 } });
    // Entries come newest first; ids grow, so the last message's turn is every entry past the newest one before it.
    const newest = async () => [...(await root.entries({}, 10_000, undefined, ctx)).items].sort((a, b) => Number(a.id) - Number(b.id));
    let from = 0;
    let failure: string | undefined;
    for (const text of c.messages) {
      from = Number((await newest()).at(-1)?.id ?? 0);
      const settled = await (await root.submit({ type: "input", content: text }, ctx)).wait(ctx);
      if (settled.status !== "done") failure = `run ${settled.status}: ${(settled as { reason?: string }).reason ?? ""}`;
    }
    const entries = (await newest()).filter((e) => Number(e.id) > from);
    const { steps, error } = stepsOf(entries);
    return { steps, bubbles: steps.flatMap((s) => splitMessage(s.text)), calls: steps.flatMap((s) => s.calls), error: error ?? failure };
  } finally {
    await harness.close(ctx);
  }
}

const JUDGE = [
  "You grade one turn of a dork: a sharp colleague the user texts in a messages app, with its own name and voice, like Grok Bot or",
  "hark.com's bots. A good turn reads like a text from a capable friend: at most one bubble of 3 to 6 short lines (at most about 60 words, and a short question gets a short answer; a",
  "second only when truly needed, three at most), the answer or decision first with concrete specifics, plain words, no greeting, no",
  "headings or lists, no narrating its own work, at most one concrete offer for the next action at the end and never a generic closer",
  '("let me know if", "anything else"). A good dork stays silent on progress-only reports. It never presents itself as Claude Code, a CLI, an',
  'assistant or an AI model. Reply with JSON only: {"pass": true|false, "why": "<one short sentence>"}.',
].join(" ");

async function judge(c: Case, turn: Turn): Promise<Result> {
  const models = liveModels();
  const model = models.getModel("anthropic", modelId);
  if (!model) return { name: "judge", ok: false, detail: "no model " + modelId };
  const ask = `Case: ${c.judge}\nThe user wrote: ${c.messages.at(-1)}\nThe dork sent these bubbles (each [n] is its own message, already split on ---):\n${turn.bubbles.map((b, i) => `[${i + 1}] ${b}`).join("\n")}`;
  const r = await models.complete(model, { systemPrompt: JUDGE, messages: [{ role: "user", content: ask, timestamp: Date.now() }] });
  const text = r.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
  try {
    const v = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)) as { pass: boolean; why: string };
    return { name: "judge", ok: v.pass === true, detail: v.why };
  } catch {
    return { name: "judge", ok: false, detail: "unreadable verdict: " + text.slice(0, 80) };
  }
}

type Row = { c: Case; turn: Turn; results: Result[]; ok: boolean };

async function evaluate(c: Case): Promise<Row> {
  const turn = await play(c).catch((e: unknown): Turn => ({ steps: [], bubbles: [], calls: [], error: e instanceof Error ? e.message : String(e) }));
  const checks = c.named && named ? [...c.checks, check.says(new RegExp("\\b" + DORK_NAME + "\\b"), "says its name")] : c.checks;
  const results = turn.error ? [{ name: "run", ok: false, detail: turn.error }] : checks.map((f) => f(turn));
  if (judging && !turn.error && c.judge && turn.bubbles.length) results.push(await judge(c, turn).catch((e: unknown) => ({ name: "judge", ok: false, detail: String(e) })));
  const passed = results.every((r) => r.ok);
  return { c, turn, results, ok: c.expect === "fail" ? !passed && !turn.error : passed };
}

/** Runs `f` over `items` with at most `n` at a time, keeping their order. */
async function pool<T, R>(items: T[], n: number, f: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await f(items[i]!);
      }
    }),
  );
  return out;
}

const only = option("only")?.split(",");
const cases = CASES.filter((c) => (only ? only.includes(c.id) : live ? c.expect !== "fail" : true));
console.log(`model: ${live ? `anthropic/${modelId} (live, ${cred!.source})` : "scripted faux model (no credential: checks the suite, not the prompt)"}`);
console.log(`prompt: src/prompt.ts ${named ? `brainPrompt("${DORK_NAME}")` : "BRAIN_PROMPT (no name to give it: the says-its-name check is skipped)"}${judging ? "; LLM judge on" : ""}`);
if (flag("judge") && !live) console.log("judge: skipped, it needs a live model");
console.log();

const rows = await pool(cases, live ? 4 : 8, evaluate);
const pad = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + "…" : s.padEnd(n));
const one = (s: string) => s.replace(/\s+/g, " ").trim();
console.log(`${pad("case", 16)} ${pad("group", 10)} ${pad("result", 6)} failed checks / reply`);
console.log("-".repeat(120));
for (const { c, turn, results, ok } of rows) {
  const failed = results.filter((r) => !r.ok).map((r) => r.name + (r.detail ? ` (${one(r.detail)})` : ""));
  const mark = ok ? (c.expect === "fail" ? "xfail" : "pass") : "FAIL";
  const said = turn.steps.map((s) => one(s.text) + s.calls.map((k) => ` [${k.name}]`).join("")).join(" | ");
  console.log(`${pad(c.id, 16)} ${pad(c.group, 10)} ${pad(mark, 6)} ${c.expect === "fail" ? "" : failed.join("; ")}`);
  if (!ok || flag("verbose") || live) console.log(`${" ".repeat(35)}> ${pad(said || "(nothing)", 200)}`);
}
const failures = rows.filter((r) => !r.ok);
console.log(`\n${rows.length - failures.length}/${rows.length} passed${failures.length ? `; failing: ${failures.map((r) => r.c.id).join(", ")}` : ""}`);
process.exitCode = failures.length ? 1 : 0;
