/**
 * A pi dork's brain (docs/research/pi.md): Pi Durable in a Durable Object, one per session, that is the session's bridge. A pi dork
 * has no box: its thinking runs here, so a message, a worker's report or a PR event never wakes a sandbox.
 *
 * What it does in a turn is one tool, `codemode` (brainTools.ts): web lookups, read-only repository reads, invisible research subagents,
 * artifacts and its workers are functions its scripts call. Scripts run in a CodemodeSandbox object of their own (codemodeSandbox.ts), so a
 * script never blocks this one. A worker is only for a change to a repository that ends in a PR (docs/research/dork-product-model-2026.md).
 *
 * It speaks the box bridge's protocol from inside the Worker. Commands (the owner's messages, notifies, reports) are read from the
 * session's s2 `commands` stream and acked there; the dork's replies go to its `events` stream as `assistant_message` and
 * `turn_complete`, so the thread renders them as it renders a box's turn; and the lifecycle hears `ready`, acks and
 * `turn_idle` through applyFrames, the same code the bridge's state route runs. Box jobs for a pi session (jobs.ts) start and stop
 * this object instead of a sandbox, and every command sent to the session pokes it (lifecycle.ts sendCommands).
 *
 * Pi owns the run: transcript, steering, retries and crash recovery live in this object's SQLite, and an interrupted run resumes on
 * the object's alarm. `dork_create` starts a real worker through crew.ts, keyed by Pi's call id so a rerun starts none twice; the
 * worker's reports come back as notify commands like any coordinator's. An artifact's card is written to the transcript here, between
 * what the dork said before it and its answer.
 *
 * Behind PI_BRAIN (engine.ts, api.ts). The brain runtime (Pi) is apart from the model provider: the model is the one the member the
 * dork runs for connected (modelCredentials.ts: their Anthropic, xAI or Gemini key, or OpenRouter), billed to them. A dork with none
 * holds what it is sent and answers with the connect card; once connected, the held messages run. PI_BRAIN_MODEL=scripted swaps the
 * model for a scripted one in tests (the credential is still asked for). BRAIN_WEB picks the web's sources: `live` (Workers AI and
 * Browser Run) or `fake` (brainFixtures.ts);
 * unset, live unless DEV is set, since `wrangler dev --local` cannot reach the AI binding.
 */
import { DurableObject } from "cloudflare:workers";
import { createModels } from "@earendil-works/pi-ai/models";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { googleProvider } from "@earendil-works/pi-ai/providers/google";
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter";
import { xaiProvider } from "@earendil-works/pi-ai/providers/xai";
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { RemoteCodemodeSandbox } from "@earendil-works/pi-codemode/portable";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createRegistry, Harness, ROOT_CONVERSATION_ID, type EntryRecord, type Report, type UsageState, type UserInput } from "@earendil-works/pi-durable";
import { fitImage } from "@earendil-works/pi-durable/images/fit";
import { createCloudflarePiImages } from "@earendil-works/pi-durable/images/pi-images/cloudflare";
import { Browser, browserRun } from "agents/browser";
import { browserTool } from "agents/browser/pi";
import { PiHarness } from "agents/harness/pi";
import { Lifecycle } from "agents/lifecycle";
import { MODEL_PROVIDER_INFO, type ModelProvider } from "@dorks/shared/modelProviders";
import { ARTIFACT_TOOL, attachedImages, fileMarkdown, linkCardMarkdown, parseMessageContext, SILENT_REPLY, withContext, type ArtifactCard, type TurnUsage } from "@dorks/shared";
import { S2 } from "@dorks/shared/s2";
import { BridgeWriter } from "@dorks/shared/s2Writer";
import type { Command } from "@dorks/shared/s2Records";
import { realtimeFromEnv } from "../realtime/index.ts";
import { applyFrames, type Frame } from "./bridge";
import { crewOp } from "./crew";
import type { RuntimeEnv } from "./env";
import { githubReader } from "../github/gate.ts";
import type { GithubAppEnv } from "../github/app.ts";
import { saveArtifact } from "./brainArtifacts";
import { linkCard } from "./linkCards";
import { fakeFetch, fakeRepo, fakeSearch } from "./brainFixtures";
import { brainPrompt } from "./brainPrompt";
import { brainExtensions, type CrewTool, type ResearchEvent } from "./brainTools";
import { SENT_BACK, sentBack, voiceExtension } from "./brainVoice";
import { budgetExtension, COMPACTION, LAST_ROUND, MAX_TURNS } from "./brainBudget";
import { reportError } from "./sentryReport";
import { getSession } from "./lifecycle";
import { sessionMember } from "./agentAccounts";
import { brainModelId, rosterMarkdown } from "@dorks/shared/roster";
import { memberRoster } from "./roster";
import { activeCredential, connectCard } from "./modelCredentials";
import { getImage, keepIcon, keepImage } from "./chatImages";
import { shareFile } from "./sharedFiles";
import { inputValues, requestInput, waitInput, type InputResult } from "./inputs";
import { sessionCard } from "./chatCards";
import { vaultOp, waitVault, type VaultResult } from "./vault";

const SILENT = SILENT_REPLY;
/** How long the command read waits for another command before it lets go. */
const READ_IDLE_MS = 700;
/**
 * The images of one message together, as base64: Pi keeps a message in one row of this object's SQLite, which holds at most 2 MB, so
 * several attachments share this budget. Each is fitted (pi-durable `fitImage`) to it and to 1568 px a side, what Claude scales to.
 */
const IMAGE_BUDGET = 1_500_000;
const IMAGE_SIDE = 1568;
/** How long vault_use and vault_wait wait for the owner's answer before they return `pending` (the card lives 30 minutes). */
const VAULT_WAIT_MS = 3 * 60_000;

type Message = { role: string; content: unknown; toolName?: string };
const textOf = (content: unknown) => (typeof content === "string" ? content : Array.isArray(content) ? content.flatMap((b) => (b?.type === "text" ? [String(b.text)] : [])).join("") : "");

/** The scripted model's "keep looking": a tool round after another until the turn budget's last request (brainBudget.ts), then the answer. */
function scriptedLooking(messages: readonly Message[], last: Message) {
  const ask = messages.findLastIndex((m) => m.role === "user" && textOf(m.content) !== LAST_ROUND);
  const from = ask >= 0 && /\bkeep looking\b/i.test(textOf(messages[ask]!.content)) ? ask : -1;
  const looked = from < 0 ? 0 : messages.slice(from).filter((m) => m.role === "toolResult").length;
  if (from >= 0 && last.role === "user" && textOf(last.content) === LAST_ROUND) return fauxAssistantMessage(`Looked ${looked} times and stopped there. The rest is not checked yet.`);
  if (from >= 0 && (from === messages.length - 1 || last.role === "toolResult")) return fauxAssistantMessage([fauxToolCall("codemode", { code: 'text("looked")' })], { stopReason: "toolUse" });
  return undefined;
}

/** The scripted model on attached images (brain.ts input): it says how many it was shown, and their types. */
function scriptedImages(last: Message) {
  const text = textOf(last.content);
  const shown = Array.isArray(last.content) ? (last.content as { type?: string; mimeType?: string }[]).filter((b) => b?.type === "image") : [];
  if (shown.length) return fauxAssistantMessage(`I see ${shown.length} image${shown.length === 1 ? "" : "s"} (${shown.map((b) => b.mimeType).join(", ")}): ${text}`);
  return undefined;
}

/**
 * The scripted model (PI_BRAIN_MODEL=scripted): delegates "fix/build/add" asks that name a repository, runs "write up" asks as research plus an artifact, passes on reports and thanks, takes about thirty
 * seconds to answer "slowly" (for Stop), hands "on your computer" asks to computer_task, answers a "vault" ask with the first vault item
 * through vault_use and secret_fetch (to the https URL it names), echoes the rest.
 */
function scripted(messages: readonly Message[]) {
  // A changed prompt is a system entry after the user's message: the scripted model answers that message.
  const last = messages.findLast((m) => m.role !== "system");
  if (!last) return fauxAssistantMessage("(pass)");
  const special = scriptedLooking(messages, last) ?? scriptedImages(last);
  if (special) return special;
  if (last.role === "toolResult") {
    const fetched = /fetched (.*)$/s.exec(textOf(last.content));
    if (fetched) return fauxAssistantMessage("Fetched: " + fetched[1]);
    const refused = /refused (.*)$/s.exec(textOf(last.content));
    if (refused) return fauxAssistantMessage("Refused: " + refused[1]);
    return fauxAssistantMessage(/saved/.test(textOf(last.content)) ? "Done, the write-up is in the card above." : "(pass)");
  }
  // The voice check (brainVoice.ts) sent the last answer back: the rewrite.
  if (textOf(last.content).startsWith(SENT_BACK)) return fauxAssistantMessage("Pi dorks run on Pi now. Want the details?");
  // A research subagent (brainTools.ts): it reports, as if it had looked.
  if (JSON.stringify(messages.filter((m) => m.role === "system")).includes("You are a research subagent"))
    return fauxAssistantMessage("Findings: the Pi harness is the default for new agents (developers.cloudflare.com/agents/harnesses).");
  const text = textOf(last.content);
  if (/source="crew"/.test(text)) return fauxAssistantMessage("Your worker finished: " + (text.match(/> (.+)/)?.[1] ?? "done") + ".");
  if (/<dorks-event/.test(text) || /^\s*(thanks|ok)\b/i.test(text)) return fauxAssistantMessage("(pass)");
  if (/\bslowly\b/i.test(text)) return fauxAssistantMessage("Counting slowly:" + " one two three".repeat(1800));
  // A pitch full of AI tells, for the voice check to send back.
  if (/\bpitch\b/i.test(text)) return fauxAssistantMessage("Great question! Pi dorks are not just fast, but seamless \u2014 a real game-changer. That's the win.");
  const repo = text.match(/\b([\w.-]+\/[\w.-]+)\b/)?.[1];
  const code = (script: string) => fauxAssistantMessage([fauxText("On it."), fauxToolCall("codemode", { code: script })], { stopReason: "toolUse" });
  if (/\bon your computer\b/i.test(text)) return code(`await tools.computer_task(${JSON.stringify({ title: "Computer task", task: text })})`);
  const [site, elsewhere] = text.match(/https:\/\/\S+/g) ?? [];
  // "ask me for a key for <url>": a secure input form naming the URL's host, then a request to it with the value.
  if (/\bask me for\b/i.test(text) && site)
    return code(
      `try { const u = await tools.input_request({ title: "API key", fields: [{ name: "echo_token", label: "API key", kind: "secret" }], hosts: [${JSON.stringify(new URL(site).hostname)}] }); const r = await tools.secret_fetch({ url: ${JSON.stringify(site)}, headers: { "x-api-key": u.refs[0] } }); text("fetched " + r.status + " " + r.body.slice(0, 600)) } catch (e) { text("refused " + e.message) }`,
    );
  // "vault <url> <other url>": an allowed use, then a request with it to a host the card did not show.
  if (/\bvault\b/i.test(text) && site && elsewhere)
    return code(
      `const l = await tools.vault_list({}); const u = await tools.vault_use({ items: [l.items[0].name], reason: "check the API" }); try { await tools.secret_fetch({ url: ${JSON.stringify(elsewhere)}, headers: { "x-api-key": u.refs[0] } }); text("sent anyway") } catch (e) { text("refused " + e.message) }`,
    );
  if (/\bvault\b/i.test(text) && site)
    return code(
      `const l = await tools.vault_list({}); const u = await tools.vault_use({ items: [l.items[0].name], reason: "check the API" }); const r = await tools.secret_fetch({ url: ${JSON.stringify(site)}, headers: { "x-api-key": u.refs[0] } }); text("fetched " + r.status + " " + r.body.slice(0, 600))`,
    );
  if (/\b(fix|build|add|implement)\b/i.test(text) && repo) return code(`await tools.dork_create(${JSON.stringify({ repo, title: text.slice(0, 40), message: text })})`);
  // "write up ...": research, then an artifact, both through one script; the card shows before the answer.
  if (/\bwrite (it |that )?up\b/i.test(text))
    return code(
      `const r = await tools.research({ goal: ${JSON.stringify(text)}, turns: 2 }); await tools.artifact_save({ title: "Write-up", content: "# Write-up\\n\\n" + (r.report || "Nothing found.") }); text("saved")`,
    );
  return fauxAssistantMessage("Got it: " + text);
}

/** The finished assistant entries' text, in order, with the entry id each becomes the message id of. An answer the voice check sent back is never shown. */
function replies(entries: readonly EntryRecord[]) {
  const back = sentBack(entries);
  return entries.flatMap((entry) => {
    const m = entry.kind === "pi.assistant" && !back.has(String(entry.id)) ? entry.model?.[0] : undefined;
    if (!m || m.role !== "assistant" || m.stopReason === "aborted" || m.stopReason === "error") return [];
    const text = m.content
      .flatMap((b) => (b.type === "text" ? [b.text] : []))
      .join("")
      .trim();
    return text ? [{ id: entry.id, text }] : [];
  });
}

/** Tokens and cost so far; `models`: each model's tokens, to name the models a turn used. */
type UsageTotals = { input: number; output: number; cacheRead: number; cacheWrite: number; cost: number; models: Record<string, number> };

/** Pi's usage ledger summed: tokens and cost over every model and tool, and each model's cost. */
function usageTotals(state: UsageState): UsageTotals {
  const t: UsageTotals = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, models: {} };
  for (const [bucket, entries] of [
    ["model", state.models],
    ["tool", state.tools],
  ] as const)
    for (const [key, u] of Object.entries(entries ?? {})) {
      const usage = u as { input?: number; output?: number; cacheRead?: number; cacheWrite?: number; cost?: { total?: number } };
      t.input += usage.input ?? 0;
      t.output += usage.output ?? 0;
      t.cacheRead += usage.cacheRead ?? 0;
      t.cacheWrite += usage.cacheWrite ?? 0;
      t.cost += usage.cost?.total ?? 0;
      if (bucket === "model") t.models[key] = (usage.input ?? 0) + (usage.output ?? 0) + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0);
    }
  return t;
}

/** What was spent between two totals (a missing `before`: everything so far), and the models that spent it. */
function usageDelta(now: UsageTotals, before: UsageTotals | null) {
  const b = before ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, models: {} };
  return {
    input: now.input - b.input,
    output: now.output - b.output,
    cacheRead: now.cacheRead - b.cacheRead,
    cacheWrite: now.cacheWrite - b.cacheWrite,
    cost: Math.round((now.cost - b.cost) * 1e6) / 1e6,
    models: Object.keys(now.models).filter((m) => now.models[m] !== (b.models[m] ?? 0)),
  };
}

export class DorkBrain extends DurableObject<Env> {
  private readonly rt = this.env as unknown as RuntimeEnv;
  private readonly faux = fauxProvider({ provider: "scripted", models: [{ id: "scripted-brain" }], tokensPerSecond: 200 });
  private readonly registry = createRegistry();
  private readonly scriptedModel = (this.rt.PI_BRAIN_MODEL ?? "") === "scripted";
  private readonly model = this.scriptedModel ? { provider: "scripted", id: "scripted-brain" } : this.modelFor("anthropic");

  /** The web's sources: live bindings, or the fixed pages of brainFixtures.ts. */
  private readonly liveWeb = this.rt.BRAIN_WEB ? this.rt.BRAIN_WEB === "live" : !this.rt.DEV;
  /** One persistent Chromium on Browser Run for pages a fetch cannot read: live only. */
  private readonly browser = this.liveWeb && this.rt.BROWSER && this.rt.LOADER ? new Browser({ provider: browserRun(this.rt.BROWSER) }) : undefined;

  private readonly harness = new PiHarness({
    harness: ({ storage, context, instrument }) =>
      Harness.open(
        storage,
        instrument({
          models: this.models(),
          registry: this.registry,
          onReport: (r: Report) => this.report(r),
          // brainBudget.ts. After a failed run, the messages queued behind it run now, not when the next one arrives.
          settings: { compaction: COMPACTION, afterFailedRun: "continue" },
        }),
        context,
      ),
    defaults: { model: this.model, maxTurns: MAX_TURNS },
    agentName: "dork-brain",
  });
  readonly lifecycle = this.browser ? Lifecycle.install(this).use(this.browser).use(this.harness) : Lifecycle.install(this).use(this.harness);

  private writer: BridgeWriter | null = null;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS written (entry TEXT PRIMARY KEY)");
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS workers (call TEXT PRIMARY KEY, worker TEXT NOT NULL)");
    // What the owner sent before they connected a model (modelCredentials.ts): run, in order, once they do (resume).
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS held (cid TEXT PRIMARY KEY, kind TEXT NOT NULL, text TEXT NOT NULL, at INTEGER NOT NULL)");
    // Notifies that landed while a run was going (take): they run together as one follow-up when it ends (flushBatched).
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS batched (cid TEXT PRIMARY KEY, text TEXT NOT NULL, at INTEGER NOT NULL)");
    this.faux.setResponses(Array.from({ length: 1000 }, () => (context) => scripted(context.messages as never)));
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS cards (call TEXT PRIMARY KEY, bseq INTEGER NOT NULL)");
    // What each turn spent (Pi's usage(), every conversation of the session, research subagents included): one row per turn.
    ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS turn_usage (ended INTEGER PRIMARY KEY, duration_ms INTEGER NOT NULL, outcome TEXT NOT NULL, input INTEGER NOT NULL, output INTEGER NOT NULL, cache_read INTEGER NOT NULL, cache_write INTEGER NOT NULL, cost REAL NOT NULL, models TEXT NOT NULL)",
    );
    // A vault_use's card, by the call that asked: a rerun after an eviction waits on it instead of asking again.
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS vault_calls (call TEXT PRIMARY KEY, request TEXT NOT NULL)");
    // Durable research subagent runs (brainTools.ts research): kept for prod debugging (inspect / debug_inspect).
    ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS research_runs (task_id TEXT PRIMARY KEY, call_id TEXT NOT NULL, child_id TEXT NOT NULL, goal TEXT NOT NULL, status TEXT NOT NULL, why TEXT, started_at INTEGER NOT NULL, deadline_at INTEGER NOT NULL, ended_at INTEGER, duration_ms INTEGER, turns INTEGER, tool_calls INTEGER, last_tool TEXT)",
    );
    for (const extension of this.tools().extensions) this.registry.install(extension);
    // The box Stop hook's budget and AI-tell check, on each final answer (brainVoice.ts).
    // The last request of a run's turn budget tells the model to answer (brainBudget.ts).
    this.registry.install(budgetExtension());
    this.registry.install(voiceExtension({ onSentBack: (reason) => console.log("brain: reply sent back:", reason.split(":")[0]) }));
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

  /**
   * The model a provider runs a dork on: its member's roster's orchestrator pick when the provider can call it (packages/shared
   * roster.ts brainModelId), else the provider's own (PI_BRAIN_MODEL picks another Claude model, for evals).
   */
  private modelFor(provider: ModelProvider, rosterPick?: string) {
    return { provider, id: provider === "anthropic" && this.rt.PI_BRAIN_MODEL ? this.rt.PI_BRAIN_MODEL : (rosterPick ?? MODEL_PROVIDER_INFO[provider].model) };
  }

  /**
   * The member's model roster (src/runtime/roster.ts), read before each run: its guide goes in the prompt (meta `roster`, only the
   * models they can run now) and its orchestrator pick is what the brain thinks with. A failed read keeps the last guide.
   */
  private async refreshRoster(provider: ModelProvider): Promise<string | undefined> {
    try {
      const s = this.sessionId ? await getSession(this.rt, this.sessionId) : null;
      const member = s ? sessionMember(s) : null;
      if (!s || !member) return undefined;
      const { roster, connected } = await memberRoster(this.rt, s.org_id, member);
      this.meta("roster", rosterMarkdown(roster, connected) || null);
      return brainModelId(roster, provider);
    } catch (e) {
      console.error("brain: roster unread:", e instanceof Error ? e.message : e);
      return undefined;
    }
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
    await this.useBudget();
    const pick = await this.refreshRoster(c.provider);
    if (this.scriptedModel) return true;
    const m = this.modelFor(c.provider, pick);
    if (this.meta("model") !== m.provider + "/" + m.id) {
      await this.harness.session().setModel(m);
      this.meta("model", m.provider + "/" + m.id);
    }
    return true;
  }

  /** A dork made before MAX_TURNS keeps the budget its root was created with (8): set it once, before its next run. */
  private async useBudget() {
    if (this.meta("maxTurns") === String(MAX_TURNS)) return;
    await this.harness.root();
    await (await (await this.harness.pi()).conversation(ROOT_CONVERSATION_ID, BACKGROUND_CONTEXT))?.configure({ maxTurns: MAX_TURNS }, BACKGROUND_CONTEXT);
    this.meta("maxTurns", String(MAX_TURNS));
  }

  /** The brain's one tool and the functions its scripts call (brainTools.ts), over this session's sources. */
  private tools() {
    const env = this.rt;
    return brainExtensions({
      preamble: () => brainPrompt(this.meta("name"), this.meta("roster")),
      web: this.liveWeb ? { binding: env.AI } : { fetch: fakeFetch, search: fakeSearch },
      ...(this.browser ? { browser: browserTool({ browser: this.browser, loader: env.LOADER }) as never } : {}),
      repo: async (repo, path) => {
        if (!this.liveWeb && repo.toLowerCase() === "acme/shop") return fakeRepo(repo, path);
        const s = await this.session();
        return (await githubReader(env as GithubAppEnv, s.org_id, repo, "user"))(path);
      },
      crew: (tool, args, key) => this.crew(tool, args, key),
      saveArtifact: async (a, key) => {
        const s = await this.session();
        const card = await saveArtifact(env, s, a, key);
        await this.showCard(key, card);
        return { id: card.id };
      },
      shareFile: async ({ name, content }, key) => {
        const s = await this.session();
        return { markdown: fileMarkdown(await shareFile(env, s.org_id, s.id, name, new TextEncoder().encode(content), key)) };
      },
      linkCard: async (url, text) => {
        const s = await this.session();
        const { card, reason } = await linkCard(env, s.org_id, url, { keep: (bytes) => keepImage(env, s.org_id, s.id, bytes), keepIcon: (src, bytes) => keepIcon(env, s.org_id, src, bytes) });
        return { markdown: linkCardMarkdown(card.url, text || card.title || card.url), title: card.title, unfurled: card.unfurled, ...(reason ? { reason } : {}) };
      },
      onResearch: () => this.ctx.waitUntil(this.serial(() => this.settle())),
      onResearchEvent: (e) => this.recordResearch(e),
      vault: (action, args, key) => this.vault(action, args, key),
      inputs: (action, args, key) => this.inputs(action, args, key),
      // An allowed vault use or an answered input request made them this session's secure inputs, each with the hosts it may go to
      // (vault.ts performUse, inputs.ts answerInput): read per request, never kept here.
      secrets: async () => inputValues(env, await this.session()),
      // A script runs in this session's CodemodeSandbox object (codemodeSandbox.ts), so it never blocks this one.
      sandbox: new RemoteCodemodeSandbox({ remote: () => env.CODEMODE_SANDBOX.get(env.CODEMODE_SANDBOX.idFromName(this.sessionId ?? "brain")) as never }),
    });
  }

  private async session() {
    const row = this.sessionId ? await getSession(this.rt, this.sessionId) : null;
    if (!row) throw new Error("this dork no longer exists");
    return row;
  }

  /** A crew tool through crew.ts. dork_create runs once per call: a rerun after a crash finds the worker it started. */
  private async crew(tool: CrewTool, args: Record<string, unknown>, key: string) {
    if (tool === "dork_create") {
      const known = this.ctx.storage.sql.exec<{ worker: string }>("SELECT worker FROM workers WHERE call = ?", key).toArray()[0];
      if (known) return { worker: known.worker, started: true };
    }
    const row = await this.session();
    const r = (await crewOp(this.rt, row, { tool, args }).catch((e: unknown) => {
      console.error("brain: " + tool + " refused", e instanceof Error ? e.message : e);
      throw e;
    })) as { id?: string; where?: string };
    if (tool !== "dork_create") return r;
    const worker = r.id ?? "unknown";
    this.ctx.storage.sql.exec("INSERT OR IGNORE INTO workers (call, worker) VALUES (?, ?)", key, worker);
    return { worker, started: true, ...(r.where ? { where: r.where } : {}) };
  }

  /** The vault (vault.ts) for this dork's session. A use asks once per call; what the dork said so far lands before its card. */
  private async vault(action: "list" | "use" | "wait", args: Record<string, unknown>, key: string) {
    const s = await this.session();
    if (action === "list") return vaultOp(this.rt, s, { action: "list" });
    let requestId = action === "wait" ? String(args.requestId ?? "") : this.ctx.storage.sql.exec<{ request: string }>("SELECT request FROM vault_calls WHERE call = ?", key).toArray()[0]?.request;
    if (!requestId) {
      this.ctx.waitUntil(this.serial(() => this.settle()));
      requestId = ((await vaultOp(this.rt, s, { action: "use", items: args.items, reason: args.reason, hosts: args.hosts })) as VaultResult).requestId;
      this.ctx.storage.sql.exec("INSERT OR IGNORE INTO vault_calls (call, request) VALUES (?, ?)", key, requestId);
    }
    const deadline = Date.now() + VAULT_WAIT_MS;
    for (;;) {
      const r = await waitVault(this.rt, s, requestId, 8_000);
      if (r.status !== "pending" || Date.now() >= deadline) return r;
    }
  }

  /**
   * A secure input form (inputs.ts) for this dork's session, once per call (its card noted under `input:<call>` with the vault's), shown
   * in the thread after what the dork said so far. Waits like a vault use; the answer never holds a value, only the references.
   */
  private async inputs(action: "request" | "wait", args: Record<string, unknown>, key: string) {
    const s = await this.session();
    let requestId =
      action === "wait" ? String(args.requestId ?? "") : this.ctx.storage.sql.exec<{ request: string }>("SELECT request FROM vault_calls WHERE call = ?", `input:${key}`).toArray()[0]?.request;
    if (!requestId) {
      this.ctx.waitUntil(this.serial(() => this.settle()));
      const r = await requestInput(this.rt, s, { title: args.title, description: args.description, fields: args.fields, hosts: args.hosts });
      requestId = r.requestId;
      this.ctx.storage.sql.exec("INSERT OR IGNORE INTO vault_calls (call, request) VALUES (?, ?)", `input:${key}`, requestId);
      if (r.event) await sessionCard(this.rt, s.id, [r.event], `input|${requestId}|input_request`);
    }
    const deadline = Date.now() + VAULT_WAIT_MS;
    for (;;) {
      const { event, ...r }: InputResult = await waitInput(this.rt, s, requestId, 8_000);
      // The outcome's note did not go out with the answer (inputs.ts noteOutcome): this wait writes it.
      if (event) await sessionCard(this.rt, s.id, [event], `input|${requestId}|input_response`);
      if (r.status !== "pending" || Date.now() >= deadline) return r;
    }
  }

  /**
   * An artifact's card in the thread, once per call: what the dork said before it is written first, so the card lands between the ack
   * and the answer. The web draws it from the `dorks_artifact` call (ARTIFACT_TOOL). The record it goes in is noted before the append,
   * so a replay after a crash finds it in the stream (the tail is past it) instead of writing it twice.
   */
  private showCard(key: string, card: ArtifactCard) {
    return this.serial(async () => {
      const noted = this.ctx.storage.sql.exec<{ bseq: number }>("SELECT bseq FROM cards WHERE call = ?", key).toArray()[0];
      const s = await this.session();
      if (noted && (await this.writerFor(s.org_id, s.id)).lastBseq >= noted.bseq) return;
      await this.settle();
      const w = await this.writerFor(s.org_id, s.id);
      const bseq = w.lastBseq + 1;
      this.ctx.storage.sql.exec("INSERT OR REPLACE INTO cards (call, bseq) VALUES (?, ?)", key, bseq);
      const toolId = "artifact-" + card.id;
      const input: ArtifactCard = { id: card.id, title: card.title, kind: card.kind, ...(card.summary ? { summary: card.summary } : {}) };
      await w.append([
        {
          bseq,
          body: JSON.stringify([
            { type: "tool_use", toolId, name: ARTIFACT_TOOL, summary: card.title, input },
            { type: "tool_result", toolId, ok: true, preview: card.title },
          ]),
        },
      ]);
    });
  }

  /**
   * Pi's own failures (pi-durable `onReport`), which no run shows: a task crashes ended, a hook or tool that threw, a storage reset.
   * To Sentry (sentryReport.ts), tagged with the session and what failed.
   */
  private report(r: Report) {
    const { error, ...info } = r;
    const tags = {
      area: "pi-brain",
      pi_report: r.kind,
      session: this.sessionId ?? undefined,
      extension: "extension" in r ? r.extension : undefined,
      task_kind: "task" in r ? r.task?.kind : undefined,
    };
    const extra = JSON.parse(JSON.stringify(info, (_k, v: unknown) => (typeof v === "bigint" ? String(v) : v))) as Record<string, unknown>;
    this.ctx.waitUntil(reportError(this.rt, error, { message: "pi: " + r.kind, tags, extra }));
  }

  /**
   * What the turn that just ended spent: Pi's session total now, less the total at the last turn's end. Logged and kept in turn_usage;
   * returned for the turn's turn_complete (null when Pi could not say).
   */
  private async recordUsage(durationMs: number, outcome: string): Promise<TurnUsage | null> {
    try {
      const now = usageTotals(await (await this.harness.pi()).usage(BACKGROUND_CONTEXT));
      const before = JSON.parse(this.meta("usage") ?? "null") as UsageTotals | null;
      const turn = usageDelta(now, before);
      this.meta("usage", JSON.stringify(now));
      this.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO turn_usage (ended, duration_ms, outcome, input, output, cache_read, cache_write, cost, models) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        Date.now(),
        durationMs,
        outcome,
        turn.input,
        turn.output,
        turn.cacheRead,
        turn.cacheWrite,
        turn.cost,
        JSON.stringify(turn.models),
      );
      console.log("brain: turn usage " + JSON.stringify({ session: this.sessionId, durationMs, outcome, ...turn }));
      return { input: turn.input, output: turn.output, cacheRead: turn.cacheRead, cacheWrite: turn.cacheWrite, costUsd: Math.round(turn.cost * 1e6) / 1e6 };
    } catch (e) {
      console.error("brain: usage", e instanceof Error ? e.message : e);
      return null;
    }
  }

  /** Records a research subagent task's lifecycle in SQLite, Workers Logs, and Sentry (on timeout or failure). */
  private recordResearch(e: ResearchEvent) {
    try {
      if (e.phase === "started") {
        this.ctx.storage.sql.exec(
          "INSERT OR REPLACE INTO research_runs (task_id, call_id, child_id, goal, status, why, started_at, deadline_at, ended_at, duration_ms, turns, tool_calls, last_tool) VALUES (?, ?, ?, ?, 'running', NULL, ?, ?, NULL, NULL, NULL, NULL, NULL)",
          e.taskId,
          e.callId,
          e.childId,
          e.goal.slice(0, 500),
          e.startedAt,
          e.deadlineAt,
        );
        console.log(
          "brain: research started " + JSON.stringify({ session: this.sessionId, taskId: e.taskId, childId: e.childId, maxTurns: e.maxTurns, deadlineAt: new Date(e.deadlineAt).toISOString() }),
        );
        return;
      }
      this.ctx.storage.sql.exec(
        "INSERT INTO research_runs (task_id, call_id, child_id, goal, status, why, started_at, deadline_at, ended_at, duration_ms, turns, tool_calls, last_tool) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (task_id) DO UPDATE SET status = excluded.status, why = excluded.why, ended_at = excluded.ended_at, duration_ms = excluded.duration_ms, turns = excluded.turns, tool_calls = excluded.tool_calls, last_tool = excluded.last_tool",
        e.taskId,
        e.callId,
        e.childId,
        e.goal.slice(0, 500),
        e.outcome,
        e.why ?? null,
        e.startedAt,
        e.deadlineAt,
        e.endedAt,
        e.durationMs,
        e.turns,
        e.toolCalls,
        e.lastTool ?? null,
      );
      const summary = {
        session: this.sessionId,
        taskId: e.taskId,
        childId: e.childId,
        outcome: e.outcome,
        durationMs: e.durationMs,
        turns: e.turns,
        toolCalls: e.toolCalls,
        ...(e.lastTool ? { lastTool: e.lastTool } : {}),
        ...(e.why ? { why: e.why } : {}),
      };
      if (e.outcome === "timeout" || e.outcome === "failed") {
        console.error("brain: research " + e.outcome + " " + JSON.stringify(summary));
        this.ctx.waitUntil(
          reportError(this.rt, new Error(e.why ?? `research ${e.outcome}`), {
            message: `pi: research_${e.outcome}`,
            tags: { area: "pi-brain", pi_report: `research_${e.outcome}`, session: this.sessionId ?? undefined },
            extra: {
              ...summary,
              callId: e.callId,
              goal: e.goal.slice(0, 200),
              partialChars: e.partialChars,
              startedAt: new Date(e.startedAt).toISOString(),
              deadlineAt: new Date(e.deadlineAt).toISOString(),
              endedAt: new Date(e.endedAt).toISOString(),
            },
          }),
        );
      } else {
        console.log("brain: research " + e.outcome + " " + JSON.stringify(summary));
      }
    } catch (err) {
      console.error("brain: recordResearch failed", err instanceof Error ? err.message : err);
    }
  }

  /** Read-only diagnostic view of this Pi brain (debugging.ts debug_inspect): live Pi tasks, alarm, research history, and turn usage. */
  async inspect() {
    const iso = (ms: number | null | undefined) => (typeof ms === "number" && Number.isFinite(ms) ? new Date(ms).toISOString() : null);
    const [piState, nextAlarm] = await Promise.all([
      this.harness
        .pi()
        .then((pi) => pi.inspect(BACKGROUND_CONTEXT))
        .catch((e) => ({ error: e instanceof Error ? e.message : String(e) })),
      this.ctx.storage.getAlarm().catch(() => null),
    ]);
    const researchRuns = this.ctx.storage.sql
      .exec<{
        task_id: string;
        call_id: string;
        child_id: string;
        goal: string;
        status: string;
        why: string | null;
        started_at: number;
        deadline_at: number;
        ended_at: number | null;
        duration_ms: number | null;
        turns: number | null;
        tool_calls: number | null;
        last_tool: string | null;
      }>("SELECT * FROM research_runs ORDER BY started_at DESC LIMIT 20")
      .toArray()
      .map((r) => ({
        taskId: r.task_id,
        callId: r.call_id,
        childId: r.child_id,
        goal: r.goal,
        status: r.status,
        ...(r.why ? { why: r.why } : {}),
        startedAt: iso(r.started_at),
        deadlineAt: iso(r.deadline_at),
        endedAt: iso(r.ended_at),
        durationMs: r.duration_ms,
        turns: r.turns,
        toolCalls: r.tool_calls,
        ...(r.last_tool ? { lastTool: r.last_tool } : {}),
      }));
    const recentTurns = (await this.turnUsage(10)).map((t) => ({
      endedAt: iso(t.ended),
      durationMs: t.duration_ms,
      outcome: t.outcome,
      input: t.input,
      output: t.output,
      cost: t.cost,
      models: t.models,
    }));
    const count = (table: string) => this.ctx.storage.sql.exec<{ n: number }>(`SELECT count(*) AS n FROM ${table}`).toArray()[0]?.n ?? 0;
    const turnStartedAt = this.meta("turnStartedAt");
    return {
      model: this.meta("model"),
      maxTurns: this.meta("maxTurns") ? Number(this.meta("maxTurns")) : null,
      turnStartedAt: turnStartedAt ? iso(Number(turnStartedAt)) : null,
      stopped: this.meta("stopped") !== null,
      nextAlarmAt: iso(nextAlarm),
      heldCount: count("held"),
      batchedCount: count("batched"),
      workerCount: count("workers"),
      harness:
        "error" in piState
          ? piState
          : {
              scheduling: piState.scheduling,
              tasks: piState.tasks.map((t) => {
                const input = t.record.input as { call?: { name?: string }; name?: string } | null;
                const tool = input?.call?.name ?? input?.name;
                return {
                  id: String(t.record.id),
                  kind: t.record.kind,
                  ...(tool ? { tool } : {}),
                  state: t.state.kind,
                  ...(t.state.kind === "sleeping" && t.state.until !== undefined ? { until: iso(t.state.until) } : {}),
                  ...(t.state.kind === "waiting" ? { waitingOn: t.state.on.map(String) } : {}),
                  ...(t.state.kind === "blocked" ? { blockedReason: t.state.reason } : {}),
                };
              }),
              submissions: piState.submissions.map((sub) => ({
                id: String(sub.id),
                conversationId: String(sub.conversationId),
                ...(sub.requestId ? { requestId: sub.requestId } : {}),
                status: sub.status,
              })),
            },
      researchRuns,
      recentTurns,
    };
  }

  /** The newest turns' usage, newest first (turn_usage). */
  async turnUsage(limit = 20) {
    return this.ctx.storage.sql
      .exec<{ ended: number; duration_ms: number; outcome: string; input: number; output: number; cache_read: number; cache_write: number; cost: number; models: string }>(
        "SELECT * FROM turn_usage ORDER BY ended DESC LIMIT ?",
        Math.max(1, Math.min(200, limit)),
      )
      .toArray()
      .map((r) => ({ ...r, models: JSON.parse(r.models) as string[] }));
  }

  /** pi-images on WebAssembly, made on the first attachment (its instance goes after each burst of images). */
  private imageProcessor?: ReturnType<typeof createCloudflarePiImages>;

  /**
   * A message as the model sees it: its text, and each image it attaches (`![name](dorks-image:<id>)`, @dorks/shared attachments.ts) as an
   * image part, fitted to IMAGE_BUDGET before Pi stores it, so the transcript never changes later. An image that cannot be loaded or
   * prepared stays a note in the text. A plain message is its text.
   */
  private async input(text: string): Promise<UserInput> {
    const s = await this.session();
    const a = await attachedImages(text, (id) => getImage(this.rt, s.org_id, s.id, id));
    if (!a) return text;
    const limits = { maxWidth: IMAGE_SIDE, maxHeight: IMAGE_SIDE, maxBytes: Math.floor(IMAGE_BUDGET / Math.max(1, a.images.length)) };
    this.imageProcessor ??= createCloudflarePiImages();
    const parts: Exclude<UserInput, string> = [];
    const notes: string[] = [];
    for (const [i, img] of a.images.entries()) {
      const fitted = await fitImage(
        Uint8Array.from(atob(img.data), (c) => c.charCodeAt(0)),
        img.mime,
        limits,
        this.imageProcessor,
      ).catch((e: unknown) => ({
        kind: "omitted" as const,
        note: "it could not be prepared (" + (e instanceof Error ? e.message : String(e)) + ")",
      }));
      if (fitted.kind === "fitted") {
        parts.push(fitted.image);
        notes.push(...fitted.notes.map((n) => `Image ${i + 1}: ${n}`));
      } else notes.push(`Image ${i + 1} (${img.label}) is left out: ${fitted.note}`);
    }
    return [{ type: "text", text: [a.text, ...notes].join("\n") }, ...parts];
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
        await this.harness.submit(await this.input(h.text), { operationId: h.cid, whenBusy: "followUp", ...(note ? { onAbort: "keep" as const } : {}) }).catch((e) => {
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
    let frame: { t?: string; text?: string; events?: unknown; context?: unknown; held?: unknown } = {};
    try {
      frame = JSON.parse(cmd.body);
    } catch {}
    // The sender's device context (packages/shared messageContext.ts): one line after the message, as a box's bridge writes it.
    if (frame.t === "user_message" && typeof frame.text === "string") {
      frame.text = withContext(frame.text, parseMessageContext(frame.context));
      if (typeof frame.held === "string" && frame.held) frame.text = `${frame.text}\n\n${frame.held}`;
    }
    const s = await getSession(this.rt, this.sessionId!);
    if (!s) return;
    if (frame.t === "note") return this.writeNote(w, cmd, frame);
    if (await this.heldForModel(w, cmd, frame, s)) return;
    if ((frame.t === "user_message" || frame.t === "notify") && typeof frame.text === "string") {
      // A message steers the run it lands in; a notify (a report, a PR event) waits for the next one, as a box's bridge holds it,
      // and outlives a Stop (its sender cannot send it again): the next message runs it first.
      const note = frame.t === "notify";
      if (note && (await this.harness.pending()).length > 0) {
        // Busy: each notify queued on its own would be its own follow-up run, each one more read of the whole context. The ones that
        // land meanwhile wait here and run together when this run ends (flushBatched; docs/research/usage-limits.md).
        this.ctx.storage.sql.exec("INSERT OR IGNORE INTO batched (cid, text, at) VALUES (?, ?, ?)", cmd.cid, frame.text, Date.now());
        await w.ack(cmd);
        await applyFrames(this.rt, s, [{ t: "ack", id: cmd.cid } as Frame]);
        return;
      }
      await this.harness.submit(await this.input(frame.text), { operationId: cmd.cid, whenBusy: note ? "followUp" : "steer", ...(note ? { onAbort: "keep" as const } : {}) }).catch((e) => {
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
    if (this.sessionId)
      await this.serial(async () => {
        await this.flushBatched();
        await this.settle();
      });
  }

  /**
   * The notifies batched while a run was going (take), once nothing is left running or queued: one follow-up run with all of them, in
   * order, before the turn ends. After a Stop they wait for the next message, as kept notifies do.
   */
  private async flushBatched() {
    if (this.meta("stopped") !== null || (await this.harness.pending()).length > 0) return;
    const rows = this.ctx.storage.sql.exec<{ cid: string; text: string }>("SELECT cid, text FROM batched ORDER BY at").toArray();
    if (!rows.length) return;
    const op = rows.length === 1 ? rows[0]!.cid : `batch-${rows[0]!.cid}`;
    await this.harness.submit(await this.input(rows.map((r) => r.text).join("\n\n")), { operationId: op, whenBusy: "followUp", onAbort: "keep" }).catch((e) => {
      if (!/already|duplicate/i.test(String(e))) throw e;
    });
    for (const r of rows) this.ctx.storage.sql.exec("DELETE FROM batched WHERE cid = ?", r.cid);
    if (this.meta("turnStartedAt") === null) this.meta("turnStartedAt", String(Date.now()));
    this.ctx.waitUntil(this.settleLater(op));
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
    const usage = await this.recordUsage(Date.now() - started, stopped ? "stopped" : "done");
    const last = stopped ? undefined : fresh.at(-1);
    await w.append([
      {
        bseq: ++bseq,
        body: JSON.stringify([
          { type: "turn_complete", durationMs: Date.now() - started, outcome: stopped ? "stopped" : "done", ...(last ? { finalMessageId: last.id } : {}), ...(usage ? { usage } : {}) },
        ]),
      },
    ]);
    // A stopped turn has no final answer, so it is not quiet (infra/bridge/src/s2/normalize.ts endTurn).
    const spoke = stopped || fresh.some((r) => !SILENT.test(r.text));
    const said = fresh.filter((r) => !SILENT.test(r.text)).at(-1);
    await applyFrames(this.rt, s, [...(said ? [{ t: "preview", text: said.text.slice(0, 140) } as Frame] : []), { t: "turn_idle", ...(spoke ? {} : { quiet: true }) } as Frame]);
  }
}
