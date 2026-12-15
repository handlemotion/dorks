/**
 * The dork brain's evals: each case in cases.ts goes through Pi's real Harness (in memory) with the cloud brain's real prompt
 * (apps/cloud/src/runtime/brainPrompt.ts) and its real tools (brainTools.ts: the one `codemode` tool, with the web and acme/shop answering
 * from brainFixtures.ts, research subagents, and a crew and an artifact store that only record), then its checks (checks.ts) score the
 * turn. Prints a table and exits 1 on any failure.
 *
 * The model is live when an Anthropic credential is in the environment (ANTHROPIC_API_KEY, ANTHROPIC_OAUTH_TOKEN or
 * CLAUDE_CODE_OAUTH_TOKEN, as the Worker reads them; `pnpm eval:live` takes them from Doppler), else the scripted faux model, which
 * answers each case with its good reply: that run checks the suite, not the prompt.
 *
 * Usage: node evals/run.ts [--scripted] [--judge] [--model <id>] [--only <id,id>] [--repeat <n>] [--verbose] [--voice | --no-voice]
 */
import { createModels } from "@earendil-works/pi-ai/models";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { CodemodeSandbox } from "@earendil-works/pi-codemode";
import { createRegistry, Harness, MemoryStorage, type EntryRecord } from "@earendil-works/pi-durable";
import { DEFAULT_BRAIN_MODEL } from "@dorks/shared/claudeModels";
import { refMatches, type PrLive } from "@dorks/shared/prFacts";
import { fakeFetch, fakeRepo, fakeSearch } from "../../cloud/src/runtime/brainFixtures.ts";
import { brainPrompt } from "../../cloud/src/runtime/brainPrompt.ts";
import { brainExtensions } from "../../cloud/src/runtime/brainTools.ts";
import { sentBack, voiceExtension } from "../../cloud/src/runtime/brainVoice.ts";
import { budgetExtension, COMPACTION, MAX_TURNS } from "../../cloud/src/runtime/brainBudget.ts";
import { groundingCheck, type TurnItem } from "../../../infra/bridge/src/grounding.ts";
import { CASES, DORK_NAME, type Case, type Scripted } from "./cases.ts";
import { check, toBubbles, type Call, type Result, type Step, type Turn } from "./checks.ts";

const ctx = BACKGROUND_CONTEXT;
const argv = process.argv.slice(2);
const flag = (name: string) => argv.includes("--" + name);
const option = (name: string) => {
  const i = argv.indexOf("--" + name);
  return i >= 0 ? argv[i + 1] : undefined;
};

/** The one Anthropic credential: a key first, then a subscription token. */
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

/** The prompt as the brain renders it for a dork named DORK_NAME. */
const SYSTEM = brainPrompt(DORK_NAME);

function liveModels() {
  const env = async (name: string) => (cred && name === cred.name ? cred.value : undefined);
  const models = createModels({ authContext: { env, fileExists: async () => false } });
  models.setProvider(anthropicProvider());
  return models;
}

/** What the brain's crew and artifact store did in a run: they record, start no one and store nothing. */
type Effects = { workers: number; titles: string[]; artifacts: string[] };

/** pr_status over the case's GitHub (none: it knows no PRs), answering as crew.ts does. */
function prStatus(github: PrLive[], args: Record<string, unknown>) {
  const asked = (Array.isArray(args.prs) ? args.prs : []).map((s) => String(s).trim());
  const open = asked.some((s) => s.toLowerCase() === "open");
  const refs = asked.flatMap((s) => {
    const m = /(?:github\.com\/([\w.-]+\/[\w.-]+)\/pull\/|([\w.-]+\/[\w.-]+)#|#)?(\d+)$/.exec(s);
    return m ? [{ repo: m[1] ?? m[2], number: Number(m[3]) }] : [];
  });
  const prs = open ? github : github.filter((p) => refs.some((r) => refMatches(r, p)));
  const errors = refs.filter((r) => !prs.some((p) => refMatches(r, p))).map((r) => ({ ref: `#${r.number}`, error: "GitHub could not find this pull request" }));
  return { tool: "pr_status", prs, errors, ...(open ? { open: { repos: ["acme/shop"] } } : {}) };
}

/** The cloud brain's tools over fixed sources (brainFixtures.ts), scripts in pi-codemode's Node sandbox. */
function tools(effects: Effects, github: PrLive[] = []) {
  return brainExtensions({
    preamble: () => SYSTEM,
    web: { fetch: fakeFetch, search: fakeSearch },
    repo: fakeRepo,
    crew: async (tool, args) =>
      tool === "dork_create"
        ? (effects.titles.push(String(args.title ?? "")), { worker: "w_" + ++effects.workers, started: true, model: "Opus 5.5", effort: "high" })
        : tool === "dork_send"
          ? { tool: "dork_send", id: String(args.id ?? ""), delivery: "message" }
          : tool === "pr_status"
            ? prStatus(github, args)
            : tool === "build_list"
              ? { tool: "build_list", builds: [], local: true, mac: false }
              : tool === "connect"
                ? {
                    tool: "connect",
                    id: "0b6c2f4e-8f43-4c5e-9d1a-2a7f3f1c9b10",
                    provider: "namespace",
                    status: "waiting",
                    step: "Waiting for you to approve Namespace in your browser",
                    message: "Namespace (Mac workers): Waiting for you to approve Namespace in your browser. Waiting on the owner.",
                  }
                : { workers: effects.titles.map((title, i) => ({ id: "w_" + (i + 1), title, repo: "acme/shop", state: "working" })) },
    saveArtifact: async (a) => (effects.artifacts.push(a.title), { id: "a" + effects.artifacts.length }),
    sandbox: new CodemodeSandbox(),
  });
}

const isResearcher = (messages: readonly { role: string }[]) => JSON.stringify(messages.filter((m) => m.role === "system")).includes("You are a research subagent");

/** The faux model's answer to a request: the case's scripted message for this user message and this step of its turn. */
function scriptedReply(c: Case, messages: readonly { role: string }[]) {
  // A research subagent (brainTools.ts), told so in its instructions (a system message's sections): it reports, as if it had looked.
  if (isResearcher(messages)) return fauxAssistantMessage("Findings: Cloudflare's docs say to start new agents on the Pi harness (developers.cloudflare.com/agents/harnesses).");
  const asked = messages.filter((m) => m.role === "user").length;
  const lastUser = messages.map((m) => m.role).lastIndexOf("user");
  const step = messages.slice(lastUser + 1).filter((m) => m.role === "assistant").length;
  const s: Scripted = c.scripted[asked - 1]?.[step] ?? { text: "(pass)" };
  const content = [...(s.text ? [fauxText(s.text)] : []), ...(s.call ? [fauxToolCall(s.call[0], s.call[1])] : [])];
  return fauxAssistantMessage(content, { stopReason: s.call ? "toolUse" : "stop" });
}

/** A codemode call is the functions its script calls (`tools.<name>(`), each with the script as its args; any other call is itself. */
function callsOf(name: string, args: Record<string, unknown>): Call[] {
  if (name !== "codemode" || typeof args.code !== "string") return [{ name, args }];
  const nested = [...args.code.matchAll(/\btools\.(\w+)\s*\(/g)].map((m) => ({ name: m[1]!, args }));
  return nested.length ? nested : [{ name, args }];
}

function stepsOf(entries: readonly EntryRecord[]): { steps: Step[]; error?: string } {
  const steps: Step[] = [];
  let error: string | undefined;
  // A reply the voice check sent back is never shown (brain.ts replies): it keeps only its calls, as the gate's first reply does.
  const back = sentBack(entries);
  for (const entry of entries) {
    const m = entry.kind === "pi.assistant" ? entry.model?.[0] : undefined;
    if (!m || m.role !== "assistant") continue;
    if (m.stopReason === "error" || m.stopReason === "aborted") error = m.errorMessage ?? m.stopReason;
    const text = back.has(String(entry.id)) ? "" : m.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
    const calls: Call[] = m.content.flatMap((b) => (b.type === "toolCall" ? callsOf(b.name, b.arguments as Record<string, unknown>) : []));
    steps.push({ text, calls });
  }
  return { steps, error };
}

/**
 * --gate: the coordinator's Stop hook (infra/bridge grounding.ts) on this reply: one small-model call over the turn; a reply it flags is
 * sent back once with the list, and the rewrite is what the user reads (and what the checks score). The first reply keeps only its calls.
 */
async function regate(
  c: Case,
  entries: EntryRecord[],
  newest: () => Promise<EntryRecord[]>,
  submit: (content: string) => Promise<{ wait: (x: typeof ctx) => Promise<{ status: string }> }>,
): Promise<{ entries: EntryRecord[]; earlier: Step[]; failure?: string }> {
  const said = stepsOf(entries).steps;
  const reason = await gate(
    c,
    entries,
    said
      .map((s) => s.text)
      .filter((t) => t.trim())
      .at(-1) ?? "",
  );
  if (!reason) return { entries, earlier: [] };
  if (flag("verbose")) console.log(`  [${c.id}] gate: ${reason}`);
  gated.push(c);
  const mark = Number((await newest()).at(-1)?.id ?? 0);
  const settled = await (await submit(reason)).wait(ctx);
  return {
    entries: (await newest()).filter((e) => Number(e.id) > mark),
    earlier: said.map((s) => ({ text: "", calls: s.calls })),
    failure: settled.status !== "done" ? `gated run ${settled.status}` : undefined,
  };
}

/** Sends the case's messages one at a time and returns the turn of the last one. */
async function play(c: Case): Promise<Turn> {
  const faux = fauxProvider({ provider: "scripted", models: [{ id: "scripted-brain" }] });
  faux.setResponses(Array.from({ length: 50 }, () => (context: { messages: readonly { role: string }[] }) => scriptedReply(c, context.messages)));
  const models = live ? liveModels() : createModels();
  if (!live) models.setProvider(faux.provider);
  const registry = createRegistry();
  const effects: Effects = { workers: 0, titles: [], artifacts: [] };
  const brain = tools(effects, c.github);
  for (const extension of brain.extensions) registry.install(extension);
  registry.install(budgetExtension()); // the brain's turn budget (brainBudget.ts)
  if (voiced(c)) registry.install(voiceCheck(c));
  const harness = await Harness.open(new MemoryStorage(), { models, registry, settings: { compaction: COMPACTION, afterFailedRun: "continue" } }, ctx);
  try {
    const model = live ? { provider: "anthropic", modelId } : { provider: "scripted", modelId: "scripted-brain" };
    const root = await harness.root(ctx, { agent: { model, maxTurns: MAX_TURNS } });
    // Entries come newest first; ids grow, so the last message's turn is every entry past the newest one before it.
    const newest = async () => [...(await root.entries({}, 10_000, undefined, ctx)).items].sort((a, b) => Number(a.id) - Number(b.id));
    let from = 0;
    let failure: string | undefined;
    let before = 0;
    const history: Step[][] = [];
    for (const text of c.messages) {
      before = effects.workers;
      from = Number((await newest()).at(-1)?.id ?? 0);
      const settled = await (await root.submit({ type: "input", content: text }, ctx)).wait(ctx);
      if (settled.status !== "done") failure = `run ${settled.status}: ${(settled as { reason?: string }).reason ?? ""}`;
      history.push(stepsOf((await newest()).filter((e) => Number(e.id) > from)).steps);
    }
    let entries = (await newest()).filter((e) => Number(e.id) > from);
    let earlier: Step[] = [];
    if (gating && !failure) ({ entries, earlier, failure } = await regate(c, entries, newest, (content) => root.submit({ type: "input", content }, ctx)));
    if (flag("verbose"))
      for (const e of entries) {
        const m = e.model?.[0];
        if (m?.role === "toolResult") console.log(`  [${c.id}] ${m.toolName}: ${JSON.stringify(m.content).slice(0, 500)}`);
      }
    const { steps: last, error } = stepsOf(entries);
    const steps = [...earlier, ...last];
    history[history.length - 1] = steps;
    return {
      steps,
      history,
      bubbles: steps.flatMap((s) => toBubbles(s.text)),
      calls: steps.flatMap((s) => s.calls),
      error: error ?? failure,
      started: { turn: effects.workers - before, all: effects.workers },
    };
  } finally {
    await harness.close(ctx);
  }
}

/** The cases whose reply the voice check sent back, for the summary. */
const sentBackCases: string[] = [];
/** The brain's voice check (brainVoice.ts), as brain.ts installs it: live by default (--no-voice drops it), scripted where a case asks or --voice. */
const voiced = (c: Case) => c.voiceCheck === true || flag("voice") || (live && !flag("no-voice"));
const voiceCheck = (c: Case) =>
  voiceExtension({
    onSentBack: (reason) => {
      sentBackCases.push(c.id);
      if (flag("verbose")) console.log(`  [${c.id}] sent back: ${reason}`);
    },
  });

const GATE_MODEL = option("gate-model") ?? "claude-haiku-5-5";
const gating = flag("gate") && live;
/** The cases the gate sent back, for the summary. */
const gated: Case[] = [];

/** The Stop hook's grounding check on one reply: the reason it would send back, or null (any failure lets it through, as there). */
async function gate(c: Case, entries: readonly EntryRecord[], message: string): Promise<string | null> {
  // What other agents said (crew reports and notes) is a claim; the turn's tool results are evidence.
  const items: TurnItem[] = c.messages.filter((m) => m.includes("<dorks-event")).map((m) => ({ tool: "incoming notification", input: "", output: m, claim: true }));
  for (const e of entries) {
    const m = e.model?.[0];
    if (m?.role === "toolResult") items.push({ tool: m.toolName, input: "", output: m.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n"), claim: false, error: m.isError });
  }
  const ask = c.messages.at(-1)!.includes("<dorks-event") ? "" : c.messages.at(-1)!;
  const models = liveModels();
  const model = models.getModel("anthropic", GATE_MODEL);
  if (!model) throw new Error("no gate model " + GATE_MODEL);
  return groundingCheck(message, { ask, items }, async (prompt) => {
    const r = await models.complete(model, { messages: [{ role: "user", content: prompt, timestamp: Date.now() }] });
    return r.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
  }).catch(() => null);
}

const JUDGE = [
  "You grade one turn of a dork: a sharp colleague the user texts in a messages app, with its own name and voice, like Grok Bot or",
  "hark.com's bots. A good turn reads like a text from a capable friend: one message of one or two short sentences (at most about 30 words; a second only for something the user must act on, a few words to",
  "acknowledge an instruction handed to a worker, and nothing at all for a report that needs no telling), the answer or decision first with concrete specifics, plain words, no greeting, no",
  "headings or lists, no narrating its own work, no offer or yes-or-no ask for a step it could just take (it takes obvious, low-risk steps",
  "and says so; it asks only for the user's call: money, something irreversible, an outward-facing act, a real choice), never a generic closer",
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
  const checks = c.named ? [...c.checks, check.says(new RegExp("\\b" + DORK_NAME + "\\b"), "says its name")] : c.checks;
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
const repeat = Math.max(1, Number(option("repeat") ?? 1));
const cases = CASES.filter((c) => (only ? only.includes(c.id) : live ? c.expect !== "fail" : true)).flatMap((c) => Array.from({ length: repeat }, () => c));
console.log(`model: ${live ? `anthropic/${modelId} (live, ${cred!.source})` : "scripted faux model (no credential: checks the suite, not the prompt)"}`);
console.log(`prompt: apps/cloud brainPrompt("${DORK_NAME}"), tools: codemode over ${tools({ workers: 0, titles: [], artifacts: [] }).names.join(", ")}${judging ? "; LLM judge on" : ""}`);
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
  // --briefs: what each worker was handed, whole (the brief cases: DORK_BRIEF).
  if (flag("briefs"))
    for (const k of turn.calls.filter((k) => k.name === "dork_create" || k.name === "dork_send" || k.name === "dork_forward"))
      console.log(`${" ".repeat(35)}${k.name}: ${typeof k.args.code === "string" ? k.args.code : JSON.stringify(k.args)}`);
}
// The false-claim rate: runs whose reply states a fact nothing in the turn shows (grounded) or a PR fact GitHub contradicts.
const FACT_CHECKS = /^(grounded|PR facts from pr_status)$/;
const factRows = rows.filter((r) => r.c.expect !== "fail" && r.results.some((x) => FACT_CHECKS.test(x.name) || x.name === "run"));
const falseClaims = factRows.filter((r) => r.results.some((x) => (FACT_CHECKS.test(x.name) || x.name === "run") && !x.ok));
if (sentBackCases.length) console.log(`voice check: sent back ${sentBackCases.length} repl${sentBackCases.length === 1 ? "y" : "ies"}: ${sentBackCases.join(", ")}`);
if (gating) console.log(`gate (${GATE_MODEL}): sent back ${gated.length} repl${gated.length === 1 ? "y" : "ies"}: ${gated.map((c) => c.id).join(", ") || "none"}`);
if (factRows.length) console.log(`\nfalse claims: ${falseClaims.length}/${factRows.length} runs (${falseClaims.map((r) => r.c.id).join(", ") || "none"})`);
// How much the dork said: every message it sent over every turn of every case (pictures and cards apart), and their words.
const spoken = rows.filter((r) => r.c.expect !== "fail").flatMap((r) => (r.turn.history ?? [r.turn.steps]).flatMap((steps) => steps.flatMap((s) => toBubbles(s.text))));
const texts = spoken.filter((b) => !/^!?\[[^\]]*\]\([^)]*\)$/.test(b.trim()));
console.log(`\nsent: ${texts.length} messages, ${texts.join(" ").split(/\s+/).filter(Boolean).length} words (every turn of ${rows.filter((r) => r.c.expect !== "fail").length} runs)`);
const failures = rows.filter((r) => !r.ok);
console.log(`\n${rows.length - failures.length}/${rows.length} passed${failures.length ? `; failing: ${failures.map((r) => r.c.id).join(", ")}` : ""}`);
process.exitCode = failures.length ? 1 : 0;
