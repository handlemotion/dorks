/**
 * Spike: a dork's always-on brain as Pi Durable in a Durable Object (docs/research/pi.md).
 *
 * One object per dork. Pi owns the run: transcript, inbox (steer / follow-up), retries and crash recovery, in this
 * object's SQLite. The brain never codes; it talks through \`say\` (one call, one chat message; its final text is not
 * shown) and hands work to a worker with \`dork_create\`. A worker's report comes back as input with its own entry kind.
 *
 * The model is a scripted pi-ai faux provider, so the spike measures the harness (wake, durability, steering), not a
 * model. Swap \`brainModels()\` for a real provider to try one.
 */
import { DurableObject } from "cloudflare:workers";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxProvider, fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { createRegistry, Harness, type ToolRegistration } from "@earendil-works/pi-durable";
import { obj, str } from "@earendil-works/pi-schema";
import { PiHarness, type PiWhenBusy } from "agents/harness/pi";
import { Lifecycle } from "agents/lifecycle";

const CREW_REPORT = "dorks.crew_report";

type ChatMessage = { id: string; at: number; text: string };
type Worker = { id: string; title: string; message: string; at: number };
type Op = { operationId: string; kind: string; submittedAt: number; settledAt: number | null; status: string | null; reason: string | null };

const Say = obj({ text: str() });
const DorkCreate = obj({ message: str(), title: str() });

/** What the scripted model does next, read from the transcript the way a model would. */
const call = (name: string, args: Record<string, string>) => fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });

function nextStep(messages: readonly { role: string; content: unknown; toolName?: string }[]) {
  const last = messages.at(-1);
  if (!last) return fauxAssistantMessage("");
  if (last.role === "toolResult") return fauxAssistantMessage(fauxText(""), { stopReason: "stop" });
  const text = typeof last.content === "string" ? last.content : JSON.stringify(last.content);
  if (text.startsWith("[report from ")) return call("say", { text: "Done: " + text.replace(/^\[report from [^\]]*\]\s*/, "") });
  if (/\b(fix|build|add|ship|implement)\b/i.test(text)) return call("dork_create", { message: text, title: text.slice(0, 40) });
  return call("say", { text: "Got it: " + text });
}

export class DorkBrain extends DurableObject<Env> {
  readonly faux = fauxProvider({ provider: "spike", models: [{ id: "scripted-brain" }], tokensPerSecond: 40 });
  readonly registry = createRegistry();

  readonly harness = new PiHarness({
    harness: ({ storage, context, instrument }) => {
      const models = createModels();
      models.setProvider(this.faux.provider);
      return Harness.open(storage, instrument({ models, registry: this.registry }), context);
    },
    defaults: { model: { provider: "spike", id: "scripted-brain" }, maxTurns: 6 },
    agentName: "dork-brain",
  });

  readonly lifecycle = Lifecycle.install(this).use(this.harness);

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS chat (id TEXT PRIMARY KEY, at INTEGER NOT NULL, text TEXT NOT NULL)");
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS workers (id TEXT PRIMARY KEY, title TEXT NOT NULL, message TEXT NOT NULL, at INTEGER NOT NULL)");
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS ops (operationId TEXT PRIMARY KEY, kind TEXT NOT NULL, submittedAt INTEGER NOT NULL, settledAt INTEGER, status TEXT, reason TEXT)");
    // Every response is decided from the transcript, so a rerun after a crash decides the same thing.
    this.faux.setResponses(Array.from({ length: 1000 }, () => (context) => nextStep(context.messages as never)));
    this.registry.install({
      name: "dork",
      sections: [{ key: "preamble", tag: false, render: () => "You are a dork. Talk only with say, one short message per call. Never code: hand work to a worker with dork_create." }],
      tools: [this.sayTool(), this.dorkCreateTool()],
    });
  }

  /** Keyed by Pi's call id, so a replay after a crash cannot post a message twice. */
  sayTool(): ToolRegistration<typeof Say> {
    return {
      name: "say",
      description: "Send the person one chat message.",
      parameters: Say,
      replay: "safe",
      execute: async ({ text }, api) => {
        this.ctx.storage.sql.exec("INSERT OR IGNORE INTO chat (id, at, text) VALUES (?, ?, ?)", api.callId, Date.now(), text);
        return { output: [{ type: "text", text: "sent" }] };
      },
    };
  }

  /** In the spike a worker is a row; the real one is a cloud session started through crew.ts. */
  dorkCreateTool(): ToolRegistration<typeof DorkCreate> {
    return {
      name: "dork_create",
      description: "Hand a coding task to a new worker session. Returns at once; its report arrives later as a message.",
      parameters: DorkCreate,
      replay: "safe",
      execute: async ({ message, title }, api) => {
        const id = "w_" + api.callId;
        this.ctx.storage.sql.exec("INSERT OR IGNORE INTO workers (id, title, message, at) VALUES (?, ?, ?, ?)", id, title, message, Date.now());
        this.ctx.storage.sql.exec("INSERT OR IGNORE INTO chat (id, at, text) VALUES (?, ?, ?)", "ack_" + api.callId, Date.now(), "On it, handed to " + title + ".");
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
    return {
      chat: this.ctx.storage.sql.exec<ChatMessage>("SELECT * FROM chat ORDER BY at").toArray(),
      workers: this.ctx.storage.sql.exec<Worker>("SELECT * FROM workers ORDER BY at").toArray(),
      ops: await this.ops(),
      pending: await this.harness.pending(),
      transcript: (await this.harness.messages()).map((e) => ({ kind: e.kind, model: JSON.stringify(e.model ?? e.data ?? null).slice(0, 300) })),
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
