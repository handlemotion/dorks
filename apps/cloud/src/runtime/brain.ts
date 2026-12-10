/**
 * A pi dork's brain (docs/research/pi.md): Pi Durable in a Durable Object, one per session, that is the session's bridge. A pi dork
 * has no box: its thinking runs here, so a message, a worker's report or a PR event never wakes a sandbox.
 *
 * It speaks the box bridge's protocol from inside the Worker. Commands (the owner's messages, notifies, reports) are read from the
 * session's s2 `commands` stream and acked there; the dork's replies go to its `events` stream as `assistant_message` and
 * `turn_complete`, so the thread renders them as it renders a box's turn; and the lifecycle hears `ready`, acks and
 * `turn_idle` through applyFrames, the same code the bridge's state route runs. Box jobs for a pi session (jobs.ts) start and stop
 * this object instead of a sandbox, and every command sent to the session pokes it (lifecycle.ts sendCommands).
 *
 * Pi owns the run: transcript, steering, retries and crash recovery live in this object's SQLite, and an interrupted run resumes on
 * the object's alarm. `dork_create` starts a real worker through crew.ts, keyed by Pi's call id so a rerun starts none twice; the
 * worker's reports come back as notify commands like any coordinator's.
 *
 * Behind PI_BRAIN (engine.ts, api.ts). The brain runtime (Pi) is apart from the model provider: the model is the one the member the
 * dork runs for connected (modelCredentials.ts: their Anthropic, xAI or Gemini key, or OpenRouter), billed to them. A dork with none
 * holds what it is sent and answers with the connect card; once connected, the held messages run. PI_BRAIN_MODEL=scripted swaps the
 * model for a scripted one in tests (the credential is still asked for).
 */
import { DurableObject } from "cloudflare:workers";
import { createModels } from "@earendil-works/pi-ai/models";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { googleProvider } from "@earendil-works/pi-ai/providers/google";
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter";
import { xaiProvider } from "@earendil-works/pi-ai/providers/xai";
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { createRegistry, Harness, type EntryRecord, type ToolRegistration } from "@earendil-works/pi-durable";
import { obj, opt, str } from "@earendil-works/pi-schema";
import { PiHarness } from "agents/harness/pi";
import { Lifecycle } from "agents/lifecycle";
import { MODEL_PROVIDER_INFO, type ModelProvider } from "@dorks/shared/modelProviders";
import { S2 } from "@dorks/shared/s2";
import { BridgeWriter } from "@dorks/shared/s2Writer";
import type { Command } from "@dorks/shared/s2Records";
import { realtimeFromEnv } from "../realtime/index.ts";
import { applyFrames, type Frame } from "./bridge";
import { crewOp } from "./crew";
import type { RuntimeEnv } from "./env";
import { brainPrompt } from "./brainPrompt";
import { getSession } from "./lifecycle";
import { sessionMember } from "./agentAccounts";
import { activeCredential, connectCard } from "./modelCredentials";

/** A reply that says nothing: SILENT_REPLY in packages/shared/src/automations.ts. */
const SILENT = /^\s*(\(pass\)|NOTHING NEW)\s*$/;
/** How long the command read waits for another command before it lets go. */
const READ_IDLE_MS = 700;

const DorkCreate = obj({ message: str(), title: str(), repo: opt(str()) });

type Message = { role: string; content: unknown; toolName?: string };
const textOf = (content: unknown) => (typeof content === "string" ? content : Array.isArray(content) ? content.flatMap((b) => (b?.type === "text" ? [String(b.text)] : [])).join("") : "");

/**
 * The scripted model (PI_BRAIN_MODEL=scripted): delegates "fix/build/add" asks, passes on reports and thanks, takes about thirty
 * seconds to answer "slowly" (for Stop), echoes the rest.
 */
function scripted(messages: readonly Message[]) {
  const last = messages.at(-1);
  if (!last || last.role === "toolResult") return fauxAssistantMessage("(pass)");
  const text = textOf(last.content);
  if (/source="crew"/.test(text)) return fauxAssistantMessage("Your worker finished: " + (text.match(/> (.+)/)?.[1] ?? "done") + ".");
  if (/<dorks-event/.test(text) || /^\s*(thanks|ok)\b/i.test(text)) return fauxAssistantMessage("(pass)");
  if (/\bslowly\b/i.test(text)) return fauxAssistantMessage("Counting slowly:" + " one two three".repeat(1800));
  const repo = text.match(/\b([\w.-]+\/[\w.-]+)\b/)?.[1];
  if (/\b(fix|build|add|implement)\b/i.test(text))
    return fauxAssistantMessage([fauxText("On it."), fauxToolCall("dork_create", { message: text, title: text.slice(0, 40), ...(repo ? { repo } : {}) })], { stopReason: "toolUse" });
  return fauxAssistantMessage("Got it: " + text);
}

/** The finished assistant entries' text, in order, with the entry id each becomes the message id of. */
function replies(entries: readonly EntryRecord[]) {
  return entries.flatMap((entry) => {
    const m = entry.kind === "pi.assistant" ? entry.model?.[0] : undefined;
    if (!m || m.role !== "assistant" || m.stopReason === "aborted" || m.stopReason === "error") return [];
    const text = m.content
      .flatMap((b) => (b.type === "text" ? [b.text] : []))
      .join("")
      .trim();
    return text ? [{ id: entry.id, text }] : [];
  });
}

export class DorkBrain extends DurableObject<Env> {
  private readonly rt = this.env as unknown as RuntimeEnv;
  private readonly faux = fauxProvider({ provider: "scripted", models: [{ id: "scripted-brain" }], tokensPerSecond: 200 });
  private readonly registry = createRegistry();
  private readonly scriptedModel = (this.rt.PI_BRAIN_MODEL ?? "") === "scripted";
  private readonly model = this.scriptedModel ? { provider: "scripted", id: "scripted-brain" } : this.modelFor("anthropic");

  private readonly harness = new PiHarness({
    harness: ({ storage, context, instrument }) => Harness.open(storage, instrument({ models: this.models(), registry: this.registry }), context),
    defaults: { model: this.model, maxTurns: 6 },
    agentName: "dork-brain",
  });
  readonly lifecycle = Lifecycle.install(this).use(this.harness);

  private writer: BridgeWriter | null = null;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS written (entry TEXT PRIMARY KEY)");
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS workers (call TEXT PRIMARY KEY, worker TEXT NOT NULL)");
    // What the owner sent before they connected a model (modelCredentials.ts): run, in order, once they do (resume).
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS held (cid TEXT PRIMARY KEY, kind TEXT NOT NULL, text TEXT NOT NULL, at INTEGER NOT NULL)");
    this.faux.setResponses(Array.from({ length: 1000 }, () => (context) => scripted(context.messages as never)));
    this.registry.install({ name: "dork", sections: [{ key: "preamble", tag: false, render: () => brainPrompt(this.meta("name")) }], tools: [this.dorkCreate()] });
    // A run that an eviction or a crash cut short resumes on the alarm; its replies are written once it settles.
    ctx.waitUntil(this.settleLater());
  }

  /** The session this object is the brain of (its name), kept on the first call. */
  private get sessionId() {
    return this.ctx.storage.sql.exec<{ value: string }>("SELECT value FROM meta WHERE key = 'session'").toArray()[0]?.value ?? null;
  }
  private meta(key: string, value?: string | null) {
    if (value === undefined) return this.ctx.storage.sql.exec<{ value: string }>("SELECT value FROM meta WHERE key = ?", key).toArray()[0]?.value ?? null;
    if (value === null) this.ctx.storage.sql.exec("DELETE FROM meta WHERE key = ?", key);
    else this.ctx.storage.sql.exec("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", key, value);
    return value;
  }

  /** The model a provider runs a dork on (PI_BRAIN_MODEL picks another Claude model, for evals). */
  private modelFor(provider: ModelProvider) {
    return { provider, id: provider === "anthropic" && this.rt.PI_BRAIN_MODEL ? this.rt.PI_BRAIN_MODEL : MODEL_PROVIDER_INFO[provider].model };
  }

  /** The member's own credential (modelCredentials.ts), or null: nothing to think with yet. */
  private async credential() {
    const s = this.sessionId ? await getSession(this.rt, this.sessionId) : null;
    return s ? activeCredential(this.rt, sessionMember(s)) : null;
  }

  /** Every provider a member can connect; pi-ai asks for the key by its env name, and gets the member's own for their active one. */
  private models() {
    if (this.scriptedModel) {
      const models = createModels();
      models.setProvider(this.faux.provider);
      return models;
    }
    const env = async (name: string) => {
      const c = await this.credential();
      return c && MODEL_PROVIDER_INFO[c.provider].env === name ? c.key : undefined;
    };
    const models = createModels({ authContext: { env, fileExists: async () => false } });
    for (const p of [anthropicProvider(), openrouterProvider(), xaiProvider(), googleProvider()]) models.setProvider(p);
    return models;
  }

  /** Points Pi at the member's provider before a run; false when they have connected none. */
  private async useCredential() {
    const c = await this.credential();
    if (!c) return false;
    if (this.scriptedModel) return true;
    const m = this.modelFor(c.provider);
    if (this.meta("model") !== m.provider + "/" + m.id) {
      await this.harness.session().setModel(m);
      this.meta("model", m.provider + "/" + m.id);
    }
    return true;
  }

  /** dork_create: a real worker through crew.ts, once per Pi call (a rerun after a crash finds the one it started). */
  private dorkCreate(): ToolRegistration<typeof DorkCreate> {
    return {
      name: "dork_create",
      description: "Hand a task that needs code, a repository or a computer to a new worker. Returns at once; its report arrives later as a message.",
      parameters: DorkCreate,
      replay: "safe",
      execute: async ({ message, title, repo }, api) => {
        const known = this.ctx.storage.sql.exec<{ worker: string }>("SELECT worker FROM workers WHERE call = ?", api.callId).toArray()[0];
        if (known) return { output: [{ type: "text", text: "worker " + known.worker + " started" }] };
        const row = this.sessionId ? await getSession(this.rt, this.sessionId) : null;
        if (!row) throw new Error("this dork no longer exists");
        const r = (await crewOp(this.rt, row, { tool: "dork_create", args: { message, title, ...(repo ? { repo } : {}) } }).catch((e: unknown) => {
          console.error("brain: dork_create refused", e instanceof Error ? e.message : e);
          throw e;
        })) as { dork?: { id?: string } };
        const worker = r.dork?.id ?? "unknown";
        this.ctx.storage.sql.exec("INSERT OR IGNORE INTO workers (call, worker) VALUES (?, ?)", api.callId, worker);
        return { output: [{ type: "text", text: "worker " + worker + " started" }] };
      },
    };
  }

  /** One thing at a time: reads, acks and writes stay in order. */
  private serial<T>(f: () => Promise<T>): Promise<T> {
    const next = this.chain.then(f, f);
    this.chain = next.catch((e) => console.error("brain:", e instanceof Error ? e.message : e));
    return next;
  }

  /** The box jobs' create and resume (jobs.ts): the brain is up; it says `ready` and reads what waits for it. */
  async start(sessionId: string) {
    this.meta("session", sessionId);
    await this.serial(async () => {
      const s = await getSession(this.rt, sessionId);
      if (!s || s.deleting) return;
      this.meta("name", s.title);
      await applyFrames(this.rt, s, [{ t: "ready" }]);
    });
    this.ctx.waitUntil(this.serial(() => this.drain()));
  }

  /** A command was sent to the session (lifecycle.ts sendCommands): read it, without making the sender wait. */
  async poke(sessionId: string) {
    this.meta("session", sessionId);
    this.ctx.waitUntil(this.serial(() => this.drain()));
  }

  /** The member connected a model (modelCredentials.ts): what the dork held runs now, in order. */
  async resume(sessionId: string) {
    this.meta("session", sessionId);
    await this.serial(async () => {
      if (!(await this.useCredential())) return;
      const held = this.ctx.storage.sql.exec<{ cid: string; kind: string; text: string }>("SELECT cid, kind, text FROM held ORDER BY at").toArray();
      for (const h of held) {
        const note = h.kind === "notify";
        // Each held message is its own run, in order: one steering the next would answer only the last.
        await this.harness.submit(h.text, { operationId: h.cid, whenBusy: "followUp", ...(note ? { onAbort: "keep" as const } : {}) }).catch((e) => {
          if (!/already|duplicate/i.test(String(e))) throw e;
        });
        this.ctx.storage.sql.exec("DELETE FROM held WHERE cid = ?", h.cid);
        if (this.meta("turnStartedAt") === null) this.meta("turnStartedAt", String(Date.now()));
        this.ctx.waitUntil(this.settleLater(h.cid));
      }
      await this.drain();
    });
  }

  /** The box jobs' destroy: forget everything. */
  async destroy() {
    this.writer = null;
    await this.ctx.storage.deleteAll();
  }

  /** The bridge's writer for this session: connect fences any earlier one, so exactly one brain writes its transcript. */
  private async writerFor(orgId: string, sessionId: string) {
    if (this.writer && !this.writer.error) return this.writer;
    const rt = realtimeFromEnv(this.rt);
    if (!rt) throw new Error("Realtime (s2) is not configured");
    const g = await rt.bridgeConnect(orgId, sessionId);
    const s2 = new S2({ token: g.token, basin: g.basin, basinUrl: g.basinUrl, encryptionKey: g.encryptionKey ?? undefined });
    this.writer = await BridgeWriter.open({ s2, streams: g.streams, fence: g.fence, refreshToken: async () => (await rt.bridgeToken(orgId, sessionId)).token });
    return this.writer;
  }

  /** Reads the commands waiting for the brain, hands each to Pi and acks it, until none comes for a moment. */
  private async drain() {
    const id = this.sessionId;
    const s = id ? await getSession(this.rt, id) : null;
    if (!s || s.deleting || s.state === "sleeping") return;
    this.meta("name", s.title); // the dork's name, for its prompt (brainPrompt): it may have been renamed since the brain started
    const w = await this.writerFor(s.org_id, s.id);
    const ac = new AbortController();
    let idle = setTimeout(() => ac.abort(), READ_IDLE_MS * 4); // the first read may wait on s2 a little longer
    try {
      for await (const cmd of w.commands(ac.signal)) {
        clearTimeout(idle);
        await this.take(w, cmd);
        idle = setTimeout(() => ac.abort(), READ_IDLE_MS);
      }
    } catch (e) {
      if (!ac.signal.aborted) throw e;
    } finally {
      clearTimeout(idle);
    }
  }

  private async take(w: BridgeWriter, cmd: Command) {
    let frame: { t?: string; text?: string; events?: unknown } = {};
    try {
      frame = JSON.parse(cmd.body);
    } catch {}
    const s = await getSession(this.rt, this.sessionId!);
    if (!s) return;
    if (frame.t === "note") return this.writeNote(w, cmd, frame);
    if (await this.heldForModel(w, cmd, frame, s)) return;
    if ((frame.t === "user_message" || frame.t === "notify") && typeof frame.text === "string") {
      // A message steers the run it lands in; a notify (a report, a PR event) waits for the next one, as a box's bridge holds it,
      // and outlives a Stop (its sender cannot send it again): the next message runs it first.
      const note = frame.t === "notify";
      await this.harness.submit(frame.text, { operationId: cmd.cid, whenBusy: note ? "followUp" : "steer", ...(note ? { onAbort: "keep" as const } : {}) }).catch((e) => {
        if (!/already|duplicate/i.test(String(e))) throw e; // a command read again after an eviction: Pi has it
      });
      await w.ack(cmd);
      if (this.meta("turnStartedAt") === null) this.meta("turnStartedAt", String(Date.now()));
      await applyFrames(this.rt, s, [{ t: "ack", id: cmd.cid } as Frame]);
      this.ctx.waitUntil(this.settleLater(cmd.cid));
      return;
    }
    // Stop: abort the running turn (Pi settles its operations unanswered and drops a reply it was still writing), and end the turn
    // as `stopped`, as the box's bridge does. Nothing running (or a run that ended and waits only to be written): only the ack.
    const stop = frame.t === "interrupt" && this.meta("turnStartedAt") !== null && (await this.harness.pending()).length > 0;
    if (stop) {
      this.meta("stopped", "1");
      await this.harness.abort().catch((e) => console.error("brain: abort", e instanceof Error ? e.message : e));
    }
    await w.ack(cmd);
    // Settled here, inside the read (serial), so a message read right after the Stop starts its own turn, never this stopped one.
    if (stop) await this.settle();
    if (frame.t === "fetch_configure") await applyFrames(this.rt, s, [{ t: "ready" }]);
  }

  /** A card the Worker adds to the thread (chatCards.ts: an input's outcome, a build draft): written as the box's bridge writes it. */
  private async writeNote(w: BridgeWriter, cmd: Command, frame: { events?: unknown }) {
    const events = Array.isArray(frame.events) ? (frame.events.filter((e) => !!e && typeof e === "object").slice(0, 50) as object[]) : [];
    if (events.length) await w.note(JSON.stringify(events));
    await w.ack(cmd);
  }

  /** No model yet: a message or report is held, and a message gets the connect card (once; a report waits quietly). */
  private async heldForModel(w: BridgeWriter, cmd: Command, frame: { t?: string; text?: string }, s: NonNullable<Awaited<ReturnType<typeof getSession>>>) {
    if ((frame.t !== "user_message" && frame.t !== "notify") || typeof frame.text !== "string" || (await this.useCredential())) return false;
    this.ctx.storage.sql.exec("INSERT OR IGNORE INTO held (cid, kind, text, at) VALUES (?, ?, ?, ?)", cmd.cid, frame.t, frame.text, Date.now());
    await w.ack(cmd);
    await applyFrames(this.rt, s, [{ t: "ack", id: cmd.cid } as Frame]);
    if (frame.t === "user_message") await this.askForModel(w, s);
    return true;
  }

  /** The connect card (modelCredentials.ts), with one line from the dork, as a turn of its own. */
  private async askForModel(w: BridgeWriter, s: NonNullable<Awaited<ReturnType<typeof getSession>>>) {
    const card = await connectCard(this.rt, s);
    if (!card) return void (await applyFrames(this.rt, s, [{ t: "turn_idle", quiet: true } as Frame]));
    const text = "I need a model to think with. Connect yours and I'll answer.";
    const id = "connect-" + crypto.randomUUID();
    let bseq = w.lastBseq;
    await w.append([{ bseq: ++bseq, body: JSON.stringify([{ type: "assistant_message", messageId: id, text }]) }]);
    await w.note(JSON.stringify([card]));
    await w.append([{ bseq: ++bseq, body: JSON.stringify([{ type: "turn_complete", durationMs: 0, outcome: "done", finalMessageId: id }]) }]);
    await applyFrames(this.rt, s, [{ t: "preview", text } as Frame, { t: "turn_idle" } as Frame]);
  }

  /** Once the run that took `operationId` (or any pending one) settles: write what it said, and end the turn when nothing is left. */
  private async settleLater(operationId?: string) {
    const ops = operationId ? [operationId] : (await this.harness.pending()).map((p) => p.operationId);
    for (const op of ops) await this.harness.wait(op).catch(() => {});
    if (this.sessionId) await this.serial(() => this.settle());
  }

  private async settle() {
    const s = await getSession(this.rt, this.sessionId!);
    if (!s || s.deleting) return;
    const all = replies(await this.harness.messages());
    const fresh = all.filter((r) => !this.ctx.storage.sql.exec("SELECT 1 FROM written WHERE entry = ?", r.id).toArray().length);
    const stopped = this.meta("stopped") !== null;
    const pending = await this.harness.pending();
    // After a Stop, the notifies it kept wait queued for the next message: they are not this turn's.
    const running = stopped ? pending.some((p) => p.status === "running") : pending.length > 0;
    if (!fresh.length && running) return;
    const w = await this.writerFor(s.org_id, s.id);
    let bseq = w.lastBseq;
    if (fresh.length) {
      await w.append(fresh.map((r) => ({ bseq: ++bseq, body: JSON.stringify([{ type: "assistant_message", messageId: r.id, text: r.text }]) })));
      for (const r of fresh) this.ctx.storage.sql.exec("INSERT OR IGNORE INTO written (entry) VALUES (?)", r.id);
    }
    if (running || this.meta("turnStartedAt") === null) return;
    const started = Number(this.meta("turnStartedAt"));
    this.meta("turnStartedAt", null);
    this.meta("stopped", null);
    const last = stopped ? undefined : fresh.at(-1);
    await w.append([
      { bseq: ++bseq, body: JSON.stringify([{ type: "turn_complete", durationMs: Date.now() - started, outcome: stopped ? "stopped" : "done", ...(last ? { finalMessageId: last.id } : {}) }]) },
    ]);
    // A stopped turn has no final answer, so it is not quiet (infra/bridge/src/s2/normalize.ts endTurn).
    const spoke = stopped || fresh.some((r) => !SILENT.test(r.text));
    const said = fresh.filter((r) => !SILENT.test(r.text)).at(-1);
    await applyFrames(this.rt, s, [...(said ? [{ t: "preview", text: said.text.slice(0, 140) } as Frame] : []), { t: "turn_idle", ...(spoke ? {} : { quiet: true }) } as Frame]);
  }
}
