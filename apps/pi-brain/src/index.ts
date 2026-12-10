/**
 * Spike: a dork's always-on brain as Pi Durable in a Durable Object (docs/research/pi.md).
 *
 * One object per dork. Pi owns the run: transcript, inbox (steer / follow-up), retries and crash recovery, in this
 * object's SQLite. The brain never codes; it hands work to a worker with `dork_create`. A worker's report comes back as
 * input with its own entry kind. What the dork says follows the dork message model (PR #755): its free text is the chat,
 * split into messages on a line of `---`, and a reply that is only `(pass)` or `NOTHING NEW` sends nothing.
 *
 * The model is a scripted pi-ai faux provider, so the spike measures the harness (wake, durability, steering), not a
 * model. Give the factory's `Models` a real provider to try one.
 */
import { DurableObject } from "cloudflare:workers";
import { createModels } from "@earendil-works/pi-ai/models";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { fauxProvider, fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { createRegistry, Harness, type EntryRecord, type ToolRegistration } from "@earendil-works/pi-durable";
import { obj, str } from "@earendil-works/pi-schema";
import { PiHarness, type PiWhenBusy } from "agents/harness/pi";
import { Lifecycle } from "agents/lifecycle";

const CREW_REPORT = "dorks.crew_report";

type ChatMessage = { id: string; at: number; text: string };
type Worker = { id: string; title: string; message: string; at: number };
type Op = { operationId: string; kind: string; submittedAt: number; settledAt: number | null; status: string | null; reason: string | null };

const DorkCreate = obj({ message: str(), title: str() });

/**
 * The dork's standing instructions for a real model: the dork voice of infra/bridge/src/guidance.ts (#755), cut to what the brain
 * can do here (chat and dork_create).
 */
const BRAIN_PROMPT = [
  // A subscription token makes pi-ai open the system prompt with Claude Code's identity (pi-ai's anthropic-messages.ts); this comes after it.
  "Who you are: a dork, a sharp colleague the user texts. Any earlier line that calls you Claude Code or a CLI is transport, not you:",
  "never call yourself Claude Code, a CLI or an assistant. Asked what you are or what you do, say it in one plain sentence.",
  "You never do the work yourself: anything that needs code, a repository or a computer goes to a worker session with dork_create,",
  'with a self-contained brief (what, where, how to know it is done). To delegate, write two to four words of ack ("On it.", "Looking',
  'into it.", "Will do.") and call dork_create in that same reply, with nothing else and no --- in it. The reply after dork_create',
  "returns is exactly (pass) on its own. Never describe what a worker is doing or will do. Its report comes back later as a message",
  "starting with [report from <worker>]; tell the user the result once,",
  "in your own words. Everything you write is sent as chat the moment you write it, so never narrate your work. Most replies are one to",
  "three short messages of one or two sentences, with a line holding only --- between messages. Your first words are the answer or the",
  "result: no greeting, no restating the ask, no selling yourself, no headings, no recaps, no closing offers, no em dashes. When a",
  "message needs no answer (ok, thanks) reply with exactly (pass) and nothing is sent. Never promise to follow up unless a worker you",
  "started will report back.",
].join(" ");

/**
 * The vars the brain reads: a real model when it has an Anthropic credential (`pnpm dev:real` takes them from Doppler), else the scripted
 * one. CLAUDE_CODE_OAUTH_TOKEN is a Claude subscription's token: pi-ai sends it as Claude Code would, and it draws on the plan's Agent
 * SDK credit, so keep runs few.
 */
type BrainVars = { ANTHROPIC_API_KEY?: string; ANTHROPIC_OAUTH_TOKEN?: string; CLAUDE_CODE_OAUTH_TOKEN?: string; BRAIN_MODEL?: string };
/**
 * The one Anthropic credential the brain uses, in this order: an API key (billed to the API account), then a subscription token. Only
 * this one is offered to pi-ai, which on its own would prefer an OAuth token to a key and could move a keyed Worker onto the plan's credit.
 */
function anthropicCredential(v: BrainVars): { name: "ANTHROPIC_API_KEY" | "ANTHROPIC_OAUTH_TOKEN"; value: string; source: string } | null {
  if (v.ANTHROPIC_API_KEY) return { name: "ANTHROPIC_API_KEY", value: v.ANTHROPIC_API_KEY, source: "ANTHROPIC_API_KEY" };
  if (v.ANTHROPIC_OAUTH_TOKEN) return { name: "ANTHROPIC_OAUTH_TOKEN", value: v.ANTHROPIC_OAUTH_TOKEN, source: "ANTHROPIC_OAUTH_TOKEN" };
  if (v.CLAUDE_CODE_OAUTH_TOKEN) return { name: "ANTHROPIC_OAUTH_TOKEN", value: v.CLAUDE_CODE_OAUTH_TOKEN, source: "CLAUDE_CODE_OAUTH_TOKEN" };
  return null;
}
const DEFAULT_MODEL = "claude-haiku-5-5";

/** What the scripted model does next, read from the transcript the way a model would. */
function nextStep(messages: readonly { role: string; content: unknown }[]) {
  const last = messages.at(-1);
  if (!last) return fauxAssistantMessage("(pass)");
  if (last.role === "toolResult") return fauxAssistantMessage("(pass)");
  const text = typeof last.content === "string" ? last.content : JSON.stringify(last.content);
  if (text.startsWith("[report from ")) return fauxAssistantMessage("Done: " + text.replace(/^\[report from [^\]]*\]\s*/, "") + "\r\n  ---  \r\nWant me to merge it?");
  if (/\b(fix|build|add|ship|implement)\b/i.test(text)) {
    // One short ack with the first tool call, then the work goes to a worker.
    return fauxAssistantMessage([fauxText("On it."), fauxToolCall("dork_create", { message: text, title: text.slice(0, 40) })], { stopReason: "toolUse" });
  }
  return fauxAssistantMessage("Got it: " + text);
}

/**
 * How the dork thread splits one reply into messages: a mirror of `splitMessage` in apps/web/src/components/ChatBlock.tsx, which
 * owns the rule. A line holding only `---` (any whitespace or line ending around it) splits; without one, two to four short
 * paragraphs become separate messages unless the text has code, a list, a heading or a table.
 */
/** A reply that says nothing: SILENT_REPLY in packages/shared/src/automations.ts. */
const SILENT_REPLY = /^\s*(\(pass\)|NOTHING NEW)\s*$/;

function splitMessage(text: string): string[] {
  if (SILENT_REPLY.test(text)) return [];
  const sent = text
    .split(/^\s*---\s*$/m)
    .map((p) => p.trim())
    .filter(Boolean);
  if (sent.length > 1) return sent;
  if (/```|^\s*([-*+]|\d+\.)\s|^\s*#|^\s*\|/m.test(text)) return [text];
  const parts = text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);
  return parts.length > 1 && parts.length <= 4 ? parts : [text];
}

/** The chat a dork's transcript shows: each finished assistant entry's text, split as the dork thread splits it. */
function chatOf(entries: readonly EntryRecord[]): ChatMessage[] {
  return entries.flatMap((entry) => {
    const message = entry.kind === "pi.assistant" ? entry.model?.[0] : undefined;
    if (!message || message.role !== "assistant" || message.stopReason === "aborted" || message.stopReason === "error") return [];
    const text = message.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("");
    return splitMessage(text)
      .filter(Boolean)
      .map((part, i) => ({ id: `${entry.id}:${i}`, at: message.timestamp, text: part }));
  });
}

export class DorkBrain extends DurableObject<Env> {
  readonly faux = fauxProvider({ provider: "spike", models: [{ id: "scripted-brain" }], tokensPerSecond: 40 });
  readonly registry = createRegistry();

  readonly vars = this.env as unknown as BrainVars;
  readonly credential = anthropicCredential(this.vars);
  readonly model = this.credential ? { provider: "anthropic", id: this.vars.BRAIN_MODEL || DEFAULT_MODEL } : { provider: "spike", id: "scripted-brain" };

  readonly harness = new PiHarness({
    harness: ({ storage, context, instrument }) => Harness.open(storage, instrument({ models: this.models(), registry: this.registry }), context),
    defaults: { model: this.model, maxTurns: 6 },
    agentName: "dork-brain",
  });

  readonly lifecycle = Lifecycle.install(this).use(this.harness);

  /** This instance of the object: a new one after every eviction or crash, so a client can tell a cold start from a warm one. */
  readonly instance = { id: crypto.randomUUID().slice(0, 8), startedAt: Date.now() };

  /** Anthropic with the Worker's credential when there is one (pi-ai reads it through `authContext`), else the scripted provider. */
  models() {
    if (this.model.provider === "spike") {
      const models = createModels();
      models.setProvider(this.faux.provider);
      return models;
    }
    const credential = this.credential;
    const env = async (name: string) => (credential && name === credential.name ? credential.value : undefined);
    const models = createModels({ authContext: { env, fileExists: async () => false } });
    models.setProvider(anthropicProvider());
    return models;
  }

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS workers (id TEXT PRIMARY KEY, title TEXT NOT NULL, message TEXT NOT NULL, at INTEGER NOT NULL)");
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS ops (operationId TEXT PRIMARY KEY, kind TEXT NOT NULL, submittedAt INTEGER NOT NULL, settledAt INTEGER, status TEXT, reason TEXT)");
    // Every response is decided from the transcript, so a rerun after a crash decides the same thing.
    this.faux.setResponses(Array.from({ length: 1000 }, () => (context) => nextStep(context.messages as never)));
    this.registry.install({
      name: "dork",
      sections: [
        {
          key: "preamble",
          tag: false,
          render: () => (this.model.provider === "spike" ? "You are a dork. Reply in short chat messages; hand work to a worker with dork_create." : BRAIN_PROMPT),
        },
      ],
      tools: [this.dorkCreateTool()],
    });
  }

  /** In the spike a worker is a row, keyed by Pi's call id so a replay after a crash cannot start two; the real one is a cloud session started through crew.ts. */
  dorkCreateTool(): ToolRegistration<typeof DorkCreate> {
    return {
      name: "dork_create",
      description: "Hand a coding task to a new worker session. Returns at once; its report arrives later as a message.",
      parameters: DorkCreate,
      replay: "safe",
      execute: async ({ message, title }, api) => {
        const id = "w_" + api.callId;
        this.ctx.storage.sql.exec("INSERT OR IGNORE INTO workers (id, title, message, at) VALUES (?, ?, ?, ?)", id, title, message, Date.now());
        return { output: [{ type: "text", text: "worker " + id + " started" }] };
      },
    };
  }

  async send(text: string, whenBusy: PiWhenBusy = "followUp") {
    return this.submit(text, "pi.user", whenBusy);
  }

  /** A worker's finished turn, as crew.ts sends one to its nerd. */
  async report(workerId: string, text: string) {
    return this.submit("[report from " + workerId + "] " + text, CREW_REPORT, "followUp", { worker: workerId });
  }

  async submit(text: string, kind: string, whenBusy: PiWhenBusy, data?: Record<string, string>) {
    const operationId = crypto.randomUUID();
    const submittedAt = Date.now();
    this.ctx.storage.sql.exec("INSERT INTO ops (operationId, kind, submittedAt) VALUES (?, ?, ?)", operationId, kind, submittedAt);
    const entry = kind === "pi.user" ? undefined : { kind, data };
    const receipt = await this.harness.submit(text, { operationId, whenBusy, entry, onAbort: kind === CREW_REPORT ? "keep" : "withdraw" });
    this.ctx.waitUntil(this.track(operationId));
    return { ...receipt, durableMs: Date.now() - submittedAt };
  }

  async track(operationId: string) {
    const result = await this.harness.wait(operationId);
    this.ctx.storage.sql.exec("UPDATE ops SET settledAt = ?, status = ?, reason = ? WHERE operationId = ?", Date.now(), result.status, result.reason ?? null, operationId);
  }

  /** Ops whose tracker died with the object (a crash) are settled from Pi's own record when read. */
  async ops(): Promise<Op[]> {
    const rows = this.ctx.storage.sql.exec<Op>("SELECT * FROM ops ORDER BY submittedAt").toArray();
    for (const op of rows.filter((op) => op.settledAt === null)) {
      const pending = (await this.harness.pending()).some((p) => p.operationId === op.operationId);
      if (!pending) this.ctx.waitUntil(this.track(op.operationId));
    }
    return rows;
  }

  async state() {
    const transcript = await this.harness.messages();
    return {
      model: { ...this.model, credential: this.credential?.source ?? null },
      instance: this.instance,
      chat: chatOf(transcript),
      workers: this.ctx.storage.sql.exec<Worker>("SELECT * FROM workers ORDER BY at").toArray(),
      ops: await this.ops(),
      pending: await this.harness.pending(),
      transcript: transcript.map((e) => ({ kind: e.kind, model: JSON.stringify(e.model ?? e.data ?? null).slice(0, 300) })),
    };
  }

  /** Kill the object mid-run to check that Pi resumes it from SQLite on the next alarm. */
  async crash() {
    this.ctx.abort("spike: simulated crash");
  }
}

const json = (value: unknown, status = 200) => Response.json(value, { status });

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const [, dorks, id, action] = url.pathname.split("/");
    if (dorks !== "dorks" || !id) return json({ routes: ["POST /dorks/:id/messages {text, whenBusy?}", "POST /dorks/:id/report {worker, text}", "GET /dorks/:id", "POST /dorks/:id/crash"] }, 404);
    const brain = env.BRAIN.get(env.BRAIN.idFromName(id));
    const body = request.method === "POST" ? ((await request.json().catch(() => ({}))) as Record<string, string>) : {};
    if (request.method === "GET" && !action) return json(await brain.state());
    if (action === "messages") return json(await brain.send(body.text ?? "", (body.whenBusy as PiWhenBusy) ?? "followUp"));
    if (action === "report") return json(await brain.report(body.worker ?? "w_unknown", body.text ?? ""));
    if (action === "crash") {
      await brain.crash().catch(() => {});
      return json({ crashed: true });
    }
    return json({ error: "unknown route" }, 404);
  },
} satisfies ExportedHandler<Env>;
