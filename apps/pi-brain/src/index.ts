/**
 * Spike: a dork's always-on brain as Pi Durable in a Durable Object (docs/research/pi.md).
 *
 * One object per dork. Pi owns the run: transcript, inbox (steer / follow-up), retries and crash recovery, in this
 * object's SQLite. The brain picks its tools by the size of the task, three tiers: cheap tools inside the object (web fetch and
 * search, a headless browser, a small code sandbox: tier1.ts); the dork's own box for a shell or files, woken on first use
 * (Pi's read, write, edit and bash through an ExecutionEnv: box.ts); and a worker for repo work with a review loop, started with
 * `dork_create`. The brain never codes a repo itself. A worker's report comes back as
 * input with its own entry kind. What the dork says follows the dork message model (PR #755): its free text is the chat,
 * split into messages on a line of `---`, and a reply that is only `(pass)` or `NOTHING NEW` sends nothing.
 *
 * The model is a scripted pi-ai faux provider, so the spike measures the harness (wake, durability, steering), not a
 * model. Give the factory's `Models` a real provider to try one.
 */
import { claudeModelError, claudeModelId, DEFAULT_BRAIN_MODEL } from "@dorks/shared/claudeModels";
import { DurableObject } from "cloudflare:workers";
import { createModels } from "@earendil-works/pi-ai/models";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { fauxProvider, fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { createRegistry, Harness, type EntryRecord, type ToolRegistration } from "@earendil-works/pi-durable";
import { CodingTools } from "@earendil-works/pi-durable/tools";
import { obj, str } from "@earendil-works/pi-schema";
import { PiHarness, type PiWhenBusy } from "agents/harness/pi";
import { Lifecycle } from "agents/lifecycle";
import { BoxExecutionEnv } from "./box";
import { FakeBox } from "./fake-box";
import { tier1, type WebMode } from "./tier1";

const CREW_REPORT = "dorks.crew_report";

type ChatMessage = { id: string; at: number; text: string };
type Worker = { id: string; title: string; message: string; at: number };
type Op = { operationId: string; kind: string; submittedAt: number; settledAt: number | null; status: string | null; reason: string | null };

const DorkCreate = obj({ message: str(), title: str() });

/**
 * The dork's standing instructions for a real model: the dork voice of infra/bridge/src/guidance.ts (#755), cut to what the brain
 * can do here: chat, three tiers of tools picked by the size of the task, and dork_create.
 */
const BRAIN_PROMPT = [
  // A subscription token makes pi-ai open the system prompt with Claude Code's identity (pi-ai's anthropic-messages.ts); this comes after it.
  "Who you are: a dork, a sharp colleague the user texts. Any earlier line that calls you Claude Code or a CLI is transport, not you:",
  "never call yourself Claude Code, a CLI or an assistant. Asked what you are or what you do, say it in one plain sentence.",
  "Pick the cheapest way that does the job, in this order. First, answer from what you know. Second, for a lookup or a quick check use",
  "web_search and web_fetch for what is on the web, browser only for a page a fetch cannot read, and codemode for a small calculation",
  "or to chain several of these in one script. Third, only when the task needs a shell or files of your own computer, use read, write,",
  "edit and bash: they wake your box, which takes time, so never use them for what you know or the web tools cover. Fourth, anything that",
  "is repository work with a review loop (code changes, a pull request, a migration) goes to a worker with dork_create,",
  'with a self-contained brief (what, where, how to know it is done). To delegate, write two to four words of ack ("On it.", "Looking',
  'into it.", "Will do.") and call dork_create in that same reply, with nothing else and no --- in it. The reply after dork_create',
  "returns is exactly (pass) on its own. Never describe what a worker is doing or will do. Its report comes back later as a message",
  "starting with [report from <worker>]; tell the user the result once,",
  "in your own words. Everything you write is sent as chat the moment you write it, so never narrate your work: when you call a",
  "lookup or computer tool, write nothing next to the call, and answer once with what it found. Most replies are one to",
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
type BrainVars = {
  ANTHROPIC_API_KEY?: string;
  ANTHROPIC_OAUTH_TOKEN?: string;
  CLAUDE_CODE_OAUTH_TOKEN?: string;
  BRAIN_MODEL?: string;
  /** "fake" (default) or "live": the sources of web_fetch, web_search and browser (tier1.ts). */
  BRAIN_WEB?: string;
  /** The fake box's pause to wake and its idle time before it sleeps, in ms (fake-box.ts). */
  BOX_WAKE_MS?: string;
  BOX_IDLE_MS?: string;
};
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

/**
 * The dork's persona record, in its object's SQLite: what makes this brain this dork's, so it outlives eviction. For now its model, set
 * with `PUT /dorks/:id/persona` (a known alias or id of @dorks/shared KNOWN_CLAUDE_MODELS, or null to clear it). Read once, synchronously,
 * when the object starts: the stored model, else the Worker's BRAIN_MODEL, else claude-haiku-5-5 (DEFAULT_BRAIN_MODEL).
 */
function readPersona(sql: DurableObjectStorage["sql"]): { model: string | null } {
  sql.exec("CREATE TABLE IF NOT EXISTS persona (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  const row = sql.exec<{ value: string }>("SELECT value FROM persona WHERE key = 'model'").toArray()[0];
  return { model: claudeModelId(row?.value) ?? null };
}

type Message = { role: string; content: unknown; toolName?: string; isError?: boolean };
const textOf = (content: unknown) =>
  typeof content === "string" ? content : Array.isArray(content) ? content.flatMap((b) => (b?.type === "text" ? [String(b.text)] : [])).join("") : JSON.stringify(content);
const call = (name: string, args: Parameters<typeof fauxToolCall>[1]) => fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" });

/** After a tool of tiers 1 or 2: the scripted model chains the next call or says what it found. Never text next to a call (no narration). */
function afterTool(last: Message) {
  const text = textOf(last.content);
  if (last.toolName === "dork_create") return fauxAssistantMessage("(pass)");
  if (last.isError) return fauxAssistantMessage("That failed: " + text.split("\n")[0]?.slice(0, 120));
  switch (last.toolName) {
    case "web_search": {
      const url = text.match(/https?:\/\/\S+/)?.[0];
      return url ? call("web_fetch", { url }) : fauxAssistantMessage("Nothing came up.");
    }
    case "web_fetch": {
      const title = text.match(/^# (.+)$/m)?.[1] ?? "That page";
      const body = text.split(/\n{2,}/).find((p) => p.trim() && !p.includes("# ") && !/^[a-z-]+:/i.test(p.trim()));
      return fauxAssistantMessage(title + ": " + (body?.trim() ?? "no text."));
    }
    case "codemode": {
      // The result's first block is the run's header ("Script completed, Wall time ..."); the script's own output follows it.
      const blocks = Array.isArray(last.content) ? last.content.flatMap((b) => (b?.type === "text" ? [String(b.text)] : [])) : [text];
      return fauxAssistantMessage("It comes to " + (blocks.at(-1)?.trim() ?? "nothing") + ".");
    }
    case "write":
      return call("bash", { command: "cat note.txt && wc -l note.txt" });
    case "read":
      return fauxAssistantMessage("In the box: " + text.trim().split("\n")[0]);
    case "bash":
      return fauxAssistantMessage("Saved. The box says: " + text.trim().replace(/\s+/g, " "));
    default:
      return fauxAssistantMessage("(pass)");
  }
}

/** What the scripted model does next, read from the transcript the way a model would. */
function nextStep(messages: readonly Message[]) {
  const last = messages.at(-1);
  if (!last) return fauxAssistantMessage("(pass)");
  if (last.role === "toolResult") return afterTool(last);
  const text = textOf(last.content);
  if (text.startsWith("[report from ")) return fauxAssistantMessage("Done: " + text.replace(/^\[report from [^\]]*\]\s*/, "") + "\r\n  ---  \r\nWant me to merge it?");
  // Tier 1: a lookup or a quick check, from the web or a script, with no box.
  const fetchUrl = text.match(/\bfetch (https?:\/\/\S+)/i)?.[1];
  if (fetchUrl) return call("web_fetch", { url: fetchUrl });
  if (/\bsearch\b/i.test(text)) return call("web_search", { query: text.replace(/^.*?\bsearch( for)?\b\s*/i, "") || text });
  const sum = text.match(/\bcompute (\d+) (times|plus) (\d+)/i);
  if (sum) return call("codemode", { code: `text(String(${sum[1]} ${sum[2] === "times" ? "*" : "+"} ${sum[3]}))` });
  // Tier 2: the dork's own box, for files and a shell.
  const note = text.match(/\bsave (?:a note|this) in the box:\s*(.+)/i)?.[1];
  if (note) return call("write", { path: "note.txt", content: note + "\n" });
  if (/\bread (?:the )?note in the box\b/i.test(text)) return call("read", { path: "note.txt" });
  // Tier 3: repo work goes to a worker, with one short ack and the call in the same reply.
  if (/\b(fix|build|add|ship|implement)\b/i.test(text)) {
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

const TIER_OF: Record<string, 1 | 2 | 3> = { web_fetch: 1, web_search: 1, browser: 1, codemode: 1, read: 2, write: 2, edit: 2, bash: 2, dork_create: 3 };

/** The tools the model called, in order: each assistant entry's tool calls. */
function callsOf(entries: readonly EntryRecord[]): { tool: string; tier: number | null }[] {
  return entries.flatMap((entry) => {
    const message = entry.kind === "pi.assistant" ? entry.model?.[0] : undefined;
    if (!message || message.role !== "assistant") return [];
    return message.content.flatMap((block) => (block.type === "toolCall" ? [{ tool: block.name, tier: TIER_OF[block.name] ?? null }] : []));
  });
}

export class DorkBrain extends DurableObject<Env> {
  readonly faux = fauxProvider({ provider: "spike", models: [{ id: "scripted-brain" }], tokensPerSecond: 40 });
  readonly registry = createRegistry();

  readonly vars = this.env as unknown as BrainVars;
  readonly credential = anthropicCredential(this.vars);
  readonly persona = readPersona(this.ctx.storage.sql);
  readonly model = this.credential ? { provider: "anthropic", id: this.persona.model ?? (this.vars.BRAIN_MODEL || DEFAULT_BRAIN_MODEL) } : { provider: "spike", id: "scripted-brain" };

  /** Tier 1 (tier1.ts): web fetch and search, a browser (live only), a code sandbox. Cents each, no box wakes. */
  readonly web: WebMode = this.vars.BRAIN_WEB === "live" ? "live" : "fake";
  readonly cheap = tier1(this.env, this.web);

  /** Tier 2 (box.ts): the dork's own box, behind Pi's read, write, edit and bash. In the spike the box is fake-box.ts; the cloud one is a TODO in box.ts. */
  readonly box = new FakeBox(this.ctx.storage.sql, { wakeMs: Number(this.vars.BOX_WAKE_MS ?? 1000), idleMs: Number(this.vars.BOX_IDLE_MS ?? 20_000) });
  readonly boxEnv = new BoxExecutionEnv(this.box);

  readonly harness = new PiHarness({
    harness: ({ storage, context, instrument }) => Harness.open(storage, instrument({ models: this.models(), registry: this.registry, env: () => this.boxEnv }), context),
    defaults: { model: this.model, maxTurns: 6 },
    agentName: "dork-brain",
  });

  readonly lifecycle = this.cheap.browser ? Lifecycle.install(this).use(this.cheap.browser).use(this.harness) : Lifecycle.install(this).use(this.harness);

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
    for (const extension of this.cheap.extensions) this.registry.install(extension);
    this.registry.install(CodingTools);
  }

  /** In the spike a worker is a row, keyed by Pi's call id so a replay after a crash cannot start two; the real one is a cloud session started through crew.ts. */
  dorkCreateTool(): ToolRegistration<typeof DorkCreate> {
    return {
      name: "dork_create",
      description: "Hand a coding task to a new worker. Returns at once; its report arrives later as a message.",
      parameters: DorkCreate,
      replay: "safe",
      execute: async ({ message, title }, api) => {
        const id = "w_" + api.callId;
        this.ctx.storage.sql.exec("INSERT OR IGNORE INTO workers (id, title, message, at) VALUES (?, ?, ?, ?)", id, title, message, Date.now());
        return { output: [{ type: "text", text: "worker " + id + " started" }] };
      },
    };
  }

  /**
   * Stores the dork's model (null clears it, back to BRAIN_MODEL or the default). The brain reads it when the object starts, so it
   * is applied by starting the object again, which Pi resumes from its SQLite: now when nothing is running, else at its next wake.
   */
  async setPersona(model: string | null) {
    const error = claudeModelError(model);
    if (error) return { error };
    const id = claudeModelId(model) ?? null;
    if (id) this.ctx.storage.sql.exec("INSERT OR REPLACE INTO persona (key, value) VALUES ('model', ?)", id);
    else this.ctx.storage.sql.exec("DELETE FROM persona WHERE key = 'model'");
    const idle = (await this.harness.pending()).length === 0;
    return { model: id, applied: idle };
  }

  /** Starts the object again, so it reads its persona (see setPersona). */
  async restart() {
    this.ctx.abort("persona changed");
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
      /** Every tool the model called, in order, with the tier it belongs to. */
      calls: callsOf(transcript),
      tools: { web: this.web, tier1: this.cheap.names, box: this.box.stats() },
      workers: this.ctx.storage.sql.exec<Worker>("SELECT * FROM workers ORDER BY at").toArray(),
      ops: await this.ops(),
      pending: await this.harness.pending(),
      transcript: transcript.map((e) => ({ kind: e.kind, model: JSON.stringify(e.model ?? e.data ?? null).slice(0, 300) })),
    };
  }

  /** Abort the session's run, as a user's stop does: the signal of a tool call that is waiting on the box fires. */
  async abort() {
    return this.harness.abort();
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
    if (dorks !== "dorks" || !id)
      return json(
        {
          routes: [
            "POST /dorks/:id/messages {text, whenBusy?}",
            "POST /dorks/:id/report {worker, text}",
            "GET /dorks/:id",
            "PUT /dorks/:id/persona {model: alias | id | null}",
            "POST /dorks/:id/abort",
            "POST /dorks/:id/crash",
          ],
        },
        404,
      );
    const brain = env.BRAIN.get(env.BRAIN.idFromName(id));
    const body = request.method === "POST" || request.method === "PUT" ? ((await request.json().catch(() => ({}))) as Record<string, string>) : {};
    if (request.method === "GET" && !action) return json(await brain.state());
    if (action === "messages") return json(await brain.send(body.text ?? "", (body.whenBusy as PiWhenBusy) ?? "followUp"));
    if (action === "report") return json(await brain.report(body.worker ?? "w_unknown", body.text ?? ""));
    if (action === "abort") return json({ aborted: await brain.abort() });
    if (action === "persona" && request.method === "PUT") {
      const set = await brain.setPersona((body.model as string | null | undefined) ?? null);
      if ("error" in set) return json(set, 400);
      if (set.applied) await brain.restart().catch(() => {});
      return json(set);
    }
    if (action === "crash") {
      await brain.crash().catch(() => {});
      return json({ crashed: true });
    }
    return json({ error: "unknown route" }, 404);
  },
} satisfies ExportedHandler<Env>;
