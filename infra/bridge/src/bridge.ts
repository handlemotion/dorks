import {
  commandFrame,
  type CommandFrame,
  crewRoleOf,
  QUESTION_TOOL,
  questionRequest,
  withContext,
  type CrewRole,
  type DorkWait,
  type MessageContext,
  type McpServerConfig,
  type PrRef,
  type SkillRef,
  type BuildVerification,
  type ToBridge,
  type TurnDeath,
  MACHINE_MEMORY_GB,
} from "@dorks/shared";
import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, chmodSync, closeSync, fsyncSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { execFile } from "node:child_process";
import { dirname, join } from "node:path";
import type { AgentAdapter, AgentContext, AgentHost, AgentProvider, Provider } from "./agent";
import { antigravity } from "./antigravity";
import { childEnv, claude, claudeLoggedIn, configDirOf } from "./claude";
import { codex } from "./codex";
import { devin } from "./devin";
import { opencode } from "./opencode";
import { standingGuidance } from "./guidance";
import type { Config } from "./config";
import { GithubToken, githubAccepts, helperCommand } from "./credentials";
import { McpOAuthProxy, type ProxyRoute } from "./mcp-proxy";
import { SecretInputs } from "./inputs";
import { HookService, type VerificationSummary, userMcpServers, writeClaudeMcpConfig, writeClaudeSettings } from "./hooks";
import { obj } from "./json";
import { resolveIdentity, type Identity } from "./runas";
import { EventPipeline } from "./events";
import { prepareRepo, prepareWorkDir, SetupError } from "./git";
import { Outbox } from "./outbox";
import { continuationPrompt, type Checkpoint } from "./resize/checkpoint";
import { ResizeCoordinator } from "./resize/coordinator";
import {
  diagnose,
  machineProbes,
  MAX_RECOVERIES,
  nextStep,
  readOpenTurn,
  recordDeath,
  recoveryPrompt,
  stalled,
  TurnJournal,
  turnPath,
  type Finding,
  type OpenTurn,
  type Probes,
} from "./turn-recovery";
import { previewMethods } from "./previews";
import { TurnEvidence } from "./grounding";
import { PrFactsLedger } from "./pr-facts";
import { callBackend } from "./prs";
import { PreviewProxies } from "./preview-proxy";
import { PreviewWatch } from "./preview-watch";
import { prLabel } from "./pr-ref";
import { prLookup } from "./pr-lookup";
import { PrSubscriptions } from "./prs";
import { errTag, type Log, type Redactor } from "./redact";
import { RpcError, RpcServer, type RpcMethods } from "./rpc";
import { Services } from "./services";
import { LiveChecks } from "./verify";
import { cleanTitle, titlePrompt } from "./title";
import { acceptCondensed, condensePrompt, needsCondensing } from "./condense";
import type { FinalAnswer } from "./s2/normalize";
import { syncSkills } from "./skills";
import { FileWatcher } from "./files";
import { isIdle, toolUses, Transcript } from "./transcript";
import { Workspace } from "./workspace";
import { SideChats } from "./side-chats";
import type { CommandEntry, Transport } from "./transport";

/** The verify judge must answer inside the Stop hook's 60 s, beside the git scan. */
const JUDGE_TIMEOUT_MS = 40_000;
/** The grounding check (grounding.ts) runs beside the other Stop checks; past this the message goes out unchecked. */
const GROUNDING_TIMEOUT_MS = 20_000;
const PROVIDERS: Record<Provider, AgentProvider> = { claude, codex, opencode, antigravity, devin };

/** Goes ahead of the messages a Stop left unread (Agent.interrupt), sent with the user's next message. */
const UNREAD_LEAD = "You were stopped before you read these messages, sent while you were working:";
const withUnread = (text: string, unread: string[]) => (unread.length ? `${UNREAD_LEAD}\n\n${unread.join("\n\n")}\n\nThe user's new message:\n\n${text}` : text);
/** Goes ahead of a PR notification written into a running turn, so the agent does not read it as a side note it can leave for later. */
const MID_TURN_LEAD =
  "This PR event arrived while you were working. Handle it now: if it is about the branch you are working on (a failing check, a conflict, a review), fold it into what you are doing before you push again; otherwise finish the step you are on, deal with it, then go back to your task.";
/**
 * Goes ahead of the user's own message written into a running turn. An agent deep in a step tends to read a steer as a side note and
 * carry on with its plan; this has it answer first, so the user sees it was read and what changes.
 */
const STEER_LEAD =
  "The user sent this while you were working. Before your next step, answer it in a sentence or two: say you read it and what you will do now (stop at once if it asks you to stop), then do that.";
/**
 * What the agent reads for a message: a PR event or the user's steer written into a running turn (`busy`) behind its lead, a message
 * to an idle agent with what a Stop left unread.
 */
function agentText(text: string, busy: boolean, notify: boolean, unread: string[]): string {
  if (!busy) return withUnread(text, unread);
  return `${notify ? MID_TURN_LEAD : STEER_LEAD}\n\n${withUnread(text, unread)}`;
}
type Configure = Extract<ToBridge, { t: "configure" }>;

export interface BridgeDeps {
  cfg: Config;
  transport: Transport;
  log: Log;
  redactor: Redactor;
  /** The environment the Claude child inherits from (minus the reserved names). Default: process.env. */
  baseEnv?: NodeJS.ProcessEnv;
  /** [node, cli.mjs]: what git's credential helper should invoke. */
  selfCommand?: [string, string];
  /** Called when the backend refuses us for good (exit 1). */
  onFatal?: () => void;
  /** Called when a reconnect is refused with `sleeping`: the box should be paused, exit 0. */
  onSleeping?: () => void;
  /** Whether GitHub accepts a token before it is handed out. Default: githubAccepts when the clone host is github.com, else none. */
  githubAccepts?: (token: string) => Promise<boolean>;
  /** Tests: the samples the resize watcher reads instead of /proc, and how long a held hook waits for the machine to stop. */
  resize?: { sampler?: ConstructorParameters<typeof ResizeCoordinator>[0]["sampler"]; hookWaitMs?: number };
  /** Tests: what the turn journal reads from the machine, how many restarts a dead turn gets, and the stall limits. */
  recovery?: { probes?: Partial<Probes>; max?: number; quietMs?: number; toolMs?: number; checkMs?: number; growWaitMs?: number };
}

/** How long a dead turn waits for the bigger machine it asked for before it is restarted where it is. */
const GROW_WAIT_MS = 90_000;
/** How often a running turn is checked for a hung agent. */
const STALL_CHECK_MS = 60_000;

/** The tool calls a line of the transcript answers (a user message's `tool_result` blocks). */
function toolResults(raw: unknown): string[] {
  const m = raw as { type?: unknown; message?: { content?: unknown } } | null;
  if (m?.type !== "user" || !Array.isArray(m.message?.content)) return [];
  return (m.message.content as { type?: unknown; tool_use_id?: unknown }[]).flatMap((b) => (b?.type === "tool_result" && typeof b.tool_use_id === "string" ? [b.tool_use_id] : []));
}

/** Thrown from start() when the backend says the box should be asleep: the process exits 0. */
export class SleepingError extends Error {}

export class Bridge {
  readonly outbox: Outbox;
  readonly pipeline: EventPipeline;
  private rpc: RpcServer;
  private github: GithubToken;
  private prs: PrSubscriptions;
  private hooks: HookService;
  /** Grow on demand (docs/resize.md): the watcher, the heavy-step check, the checkpoint file and the hold on new messages. */
  private resize: ResizeCoordinator;
  /** What a resize left on disk for this process (the box restarted on a bigger machine), until the agent has been told. */
  private found: Checkpoint | null = null;
  /** The continuation prompt is being written: messages wait behind it. */
  private continuing = false;
  /** The agent is busy with the continuation (its turn has not ended): ready must not say turn_idle. */
  private carryingOn = false;
  /** The user message of the turn that is running, for a checkpoint. */
  private turnText: string | null = null;
  /** No agent was started by this process yet: only its first one can be the one a resize restarted. */
  private firstAgent = true;
  /** The running turn on disk (turn-recovery.ts): what survives the agent, this process and the machine. */
  private turns: TurnJournal;
  private readonly probes: Probes;
  /** A turn the last bridge process left open: it died under it. Judged at the first configure. */
  private interrupted: OpenTurn | null = null;
  /** A dead turn waiting for the bigger machine it asked for, before it is restarted. */
  private recovering: { turn: OpenTurn; death: TurnDeath; timer: ReturnType<typeof setTimeout> } | null = null;
  /** When the agent last wrote anything, and the tool calls it has not had a result for: a turn with neither for too long is hung. */
  private lastOutputAt = 0;
  private toolsRunning = new Set<string>();
  private stallTimer: ReturnType<typeof setInterval> | null = null;
  /** The build's services (services.ts): started on demand by the agent. */
  private services: Services;
  /** The build's Verification from configure (docs/services.md): the defaults for booting a candidate. */
  private verification: BuildVerification | null = null;
  private verificationSetup: { repo: string; command: string } | null = null;
  /** The live-test record (verify.ts): what changed in the box's checkouts and what of it ran. */
  private live: LiveChecks;
  private previewRpc: RpcMethods;
  /** Secure inputs (docs/secure-inputs.md): the owner's values, in memory only. */
  private inputs: SecretInputs;
  /** The owner's OAuth MCP servers, behind a loopback proxy that adds a current token (mcp-proxy.ts). */
  private mcpProxy: McpOAuthProxy;
  private runAs: Identity | null;
  private agent: AgentAdapter | null = null;
  private provider: Provider = "claude";
  /** The configure the agent runs with (its model fields; Codex keeps its newest access token here). */
  private agentConfig: Configure | null = null;
  /** The owner's MCP servers as Claude Code config entries, from the last configure (each other agent translates them). */
  private userMcp: Record<string, unknown> = {};
  private agentKey = "";
  private lastSessionId: string | null = null;
  /** configure's `handoff`: the dork was moved here from another runtime, and a new session is briefed with this (hooks.ts). */
  private handoff: string | null = null;
  private latest: CommandEntry[] = [];
  private handled = new Set<string>(); // non-message command ids already processed (the subscription re-emits until the ack lands)
  private acked = new Set<string>(); // user_message ids whose ack this process has queued
  private written: Set<string>; // user_message ids already written to the CLI (persisted: survives a bridge restart)
  private chain: Promise<unknown> = Promise.resolve();
  /**
   * Messages and notifies, written to the agent one at a time on a chain of their own: never behind a configure or flush job, which
   * can wait minutes for a turn to end (a steer queued behind one would reach the agent only after the turn it was meant for).
   */
  private deliveries: Promise<unknown> = Promise.resolve();
  private flushing = 0; // flush jobs queued or running: messages wait for them, as the box may be pausing
  private unread: string[]; // messages a Stop left unread, for the user's next message (persisted: a Stop session pauses the box)
  private unsubs: (() => void)[] = [];
  private hb: ReturnType<typeof setInterval> | null = null;
  private closed = false;
  private handshaking: Promise<void> | null = null;
  private configuring = 0; // configure jobs in flight (an interrupt arriving meanwhile is deferred, not dropped)
  private configAttempts = new Map<string, number>();
  private agentCtx: { dir: string; env: NodeJS.ProcessEnv } | null = null;
  /** Lists the working tree for the composer's `@` menu (files.ts). */
  private files: FileWatcher | null = null;
  private filesDir = "";
  /** The first message to name the dork after, until a name is sent (or tried) by this process. */
  private nameFrom: string | null = null;
  /** The dork's place in a crew (docs/crew.md), from the last configure: its guidance and the crew tools its MCP server lists. */
  private role: CrewRole | null = null;
  private dorkName: string | undefined;
  private naming = false;
  private readonly cfg: Config;
  /** [node, cli.mjs]: how the git credential helper and the hooks invoke this binary. */
  private readonly self: [string, string];
  private readonly t: Transport;
  private readonly log: Log;
  private readonly redactor: Redactor;
  private readonly previews: PreviewProxies;
  private readonly previewWatch: PreviewWatch;
  /** The URLs this session opened in the user's Artifacts (preview_show, a UI service, a screenshot's page). */
  private readonly shownPreviews = new Set<string>();
  /** What pr_status read this turn: the Stop hook holds a coordinator's PR claims to it (pr-facts.ts). */
  private readonly prFacts = new PrFactsLedger();
  /** What this turn read, for the grounding check: tool results are evidence, what other agents said is a claim. */
  private readonly turnEvidence = new TurnEvidence();
  private readonly sideChats: SideChats;

  constructor(private d: BridgeDeps) {
    this.cfg = d.cfg;
    this.self = d.selfCommand ?? [process.execPath, process.argv[1]!];
    this.t = d.transport;
    this.log = d.log;
    this.redactor = d.redactor;
    this.resize = new ResizeCoordinator({
      transport: this.t,
      stateDir: this.cfg.stateDir,
      log: this.log,
      busy: () => (!!this.agent?.alive && !this.agent.idle) || !!this.recovering || !!this.continuing,
      sampler: d.resize?.sampler,
      hookWaitMs: d.resize?.hookWaitMs,
    });
    this.probes = { ...machineProbes, ...d.recovery?.probes };
    this.turns = new TurnJournal(turnPath(this.cfg.stateDir), this.probes);
    this.previews = new PreviewProxies(join(this.cfg.stateDir, "previews.json"), this.log);
    this.outbox = new Outbox(this.t, this.log, {
      batchMs: this.cfg.batchMs,
      onFatal: () => this.fatal(),
      onRenumbered: (last) => this.pipeline.setSeq(last),
      onBackendAhead: (seq) => this.pipeline.continueFrom(seq),
    });
    this.pipeline = new EventPipeline(this.outbox, this.cfg.deltaBatchMs);
    const host = (() => {
      try {
        return new URL(this.cfg.gitBaseUrl).host;
      } catch {
        return "";
      }
    })();
    this.runAs = this.cfg.runAs ? resolveIdentity(this.cfg.runAs) : null;
    this.github = new GithubToken(["github.com", host].filter(Boolean), () => this.fetchGithubToken(), d.githubAccepts ?? (host === "github.com" ? githubAccepts : undefined), this.log);
    this.prs = new PrSubscriptions(this.t, this.log);
    const env = this.d.baseEnv ?? process.env;
    // secret_run runs where the agent works, as its user (agents without hooks: Codex, OpenCode).
    this.inputs = new SecretInputs(this.t, this.redactor, this.log, () => (this.agentCtx ? { cwd: this.agentCtx.dir, env: this.agentCtx.env, runAs: this.runAs } : null));
    this.live = new LiveChecks({
      workDir: this.cfg.workDir,
      env,
      runAs: this.runAs,
      file: join(this.cfg.stateDir, "live-checks.json"),
      judge: (prompt) => this.judge(prompt),
      log: this.log,
    });
    this.hooks = new HookService({
      inputs: this.inputs,
      workDir: this.cfg.workDir,
      stateDir: this.cfg.stateDir,
      env,
      runAs: this.runAs,
      prs: this.prs,
      prStatus: prLookup(env, this.self[1], () => this.github.get()),
      services: () => this.services.summary(),
      verification: () => this.verificationSummary(),
      handoff: () => this.handoff,
      prodLike: () => Boolean(this.verificationSummary()?.data),
      live: this.live,
      beforeBash: (command) => {
        this.turns.step(command); // what was running, should the turn die under it
        return this.resize.gate.before(command);
      },
      waits: async () => {
        const r = (await callBackend(this.t, this.log, () => this.t.wait({ action: "list" }))) as { waits?: DorkWait[] } | null;
        return Array.isArray(r?.waits) ? r.waits : null;
      },
      previews: () => [...this.shownPreviews],
      // A crew coordinator writes no code.
      skipVerify: () => !PROVIDERS[this.provider].capabilities.verifyGate || this.role === "coordinator",
      brevity: () => this.role === "coordinator",
      checkHandBack: () => this.role === "coordinator" || this.role === "peer",
      skipShip: () => this.role === "coordinator",
      prFacts: () =>
        this.role === "coordinator"
          ? {
              checked: () => this.prFacts.checked(),
              readLive: (ref) => this.turnEvidence.readPr(ref),
              fetch: async (prs) => {
                const r = (await callBackend(this.t, this.log, () => this.t.crew({ tool: "pr_status", args: { prs } }))) as { prs?: unknown } | null;
                return Array.isArray(r?.prs) ? (r.prs as never[]) : null;
              },
            }
          : null,
      grounding: () => (this.role === "coordinator" ? { turn: () => this.turnEvidence.snapshot(), ask: (prompt) => this.small(prompt, GROUNDING_TIMEOUT_MS) } : null),
      log: this.log,
    });
    this.previewRpc = previewMethods(this.t, this.log, () => ({ role: this.role, provider: this.provider, runtime: this.cfg.runtime }), this.previews, {
      shared: () => void this.live.shown(),
      waiting: () => this.hooks.noteWaiting(),
      shown: (p, { localhost }) => {
        this.shownPreviews.add(p.url);
        this.previewWatch.track({ port: p.port, title: p.title, localhost });
      },
      listed: (port) => this.previewWatch.isListed(port),
      crew: (r) => this.prFacts.note(r),
      verified: (repo, tree, masked) => this.live.verifiedCandidate(repo, tree, masked),
      ended: (run) => this.live.candidateEnded(run),
    });
    this.services = new Services({
      workDir: this.cfg.workDir,
      logDir: "/tmp/dorks-services",
      runAs: this.runAs,
      env: () => this.agentCtx?.env ?? null,
      showPreview: async (port, title) => obj(await this.previewRpc["preview.show"]({ port, title })).url as string | undefined,
      hidePreview: (port) => void this.previewWatch.gone(port),
      onExercise: (e) => void this.live.exercised(e),
      log: this.log,
    });
    this.previewWatch = new PreviewWatch({
      alive: (port) => this.services.alive(port),
      hide: (ports) => callBackend(this.t, this.log, () => this.t.hidePreviews(ports)),
      show: async (p) => this.previewRpc["preview.show"]!({ ...p }),
      log: this.log,
    });
    // With privilege separation the socket lives in a directory only the Claude user can enter (the state dir itself stays root-only,
    // traversable so that path resolves).
    const sockDir = this.cfg.sockDir ?? this.cfg.stateDir;
    this.mcpProxy = new McpOAuthProxy(
      (name, stale) => this.t.mcpToken(name, stale),
      this.log,
      (v) => this.redactor.add(v),
    );
    this.rpc = new RpcServer(join(sockDir, this.runAs ? "cred/cred.sock" : "cred.sock"), this.rpcMethods(), this.runAs);
    // The Files tab and the files the agent links: the server reads and writes the box's checkouts through `call` frames (workspace.ts).
    const workspace = new Workspace({ workDir: this.cfg.workDir, primary: () => this.agentCtx?.dir ?? null, baseEnv: env, runAs: this.runAs, hidden: [this.cfg.stateDir, sockDir] });
    this.sideChats = new SideChats(
      join(this.cfg.stateDir, "side-chats"),
      PROVIDERS,
      () => (this.agentCtx && this.agentConfig ? { provider: this.provider, agent: this.agent, context: (resume, host) => this.context(resume, host) } : null),
      (value) => this.redactor.scrub(this.inputs.scrubDeep(value) as string),
    );
    this.t.onFinalAnswer?.((a) => this.condense(a));
    this.t.onCall?.(async (op, args) => (op.startsWith("side-chat.") ? this.sideChats.call(op, args) : workspace.call(op, args)));
    this.written = this.loadWritten();
    this.unread = this.loadUnread();
  }

  // ------------------------------------------------------------------ lifecycle
  async start() {
    mkdirSync(this.cfg.stateDir, { recursive: true, mode: 0o700 });
    if (this.runAs) chmodSync(this.cfg.stateDir, 0o711); // others may traverse to cred/ and the settings file, not list or read
    writeClaudeSettings(this.cfg.stateDir, this.self);
    writeClaudeMcpConfig(this.cfg.stateDir, this.self, this.rpc.sockPath);
    if (this.runAs) {
      // cred/ sits in the socket dir, which the Claude user must be able to traverse (not list) to reach it
      const sockDir = dirname(dirname(this.rpc.sockPath));
      mkdirSync(sockDir, { recursive: true, mode: 0o711 });
      chmodSync(sockDir, 0o711);
    }
    // after a resume, previews.restore: the hosted URLs still point at these ports
    await Promise.all([this.rpc.start(), this.mcpProxy.start(), this.previews.restore()]);
    this.found = this.resize.found();
    if (this.found?.sessionId) this.lastSessionId ??= this.found.sessionId;
    this.interrupted = readOpenTurn(turnPath(this.cfg.stateDir));
    if (this.interrupted?.sessionId) this.lastSessionId ??= this.interrupted.sessionId;
    await this.handshake(true);
    // After a resume the dev servers are gone and their previews still listed: the first sweeps take those down.
    for (const p of this.previews.targets()) this.previewWatch.track(p);
    this.previewWatch.start();
    this.prs.start();
    this.unsubs.push(
      this.t.subscribeCommands(
        (cmds) => this.onCommands(cmds),
        () => this.log("commands subscription error"),
      ),
    );
    this.unsubs.push(
      this.t.onReconnect(
        () =>
          void this.handshake(false)
            .then(() => !this.closed && this.prs.start())
            .catch((e) => e instanceof SleepingError && this.d.onSleeping?.()),
      ),
    );
    this.hb = setInterval(() => {
      // A dead turn waiting for its bigger machine still counts as work: the box must not be left to its auto-stop.
      this.t.heartbeat((!!this.agent?.alive && !this.agent.idle) || !!this.recovering).catch((e) => this.t.isFatal(e) && this.fatal());
    }, this.cfg.heartbeatMs);
    this.hb.unref();
    this.stallTimer = setInterval(() => this.checkStall(), this.d.recovery?.checkMs ?? STALL_CHECK_MS);
    this.stallTimer.unref();
  }

  /**
   * connect → afterBridgeSeq. On a reconnect this also replays everything above it from the outbox. A refusal with `sleeping`
   * throws SleepingError; transient failures are retried (the transport is already reconnecting underneath).
   */
  private handshake(first: boolean): Promise<void> {
    this.handshaking ??= (async () => {
      try {
        for (let attempt = 0; !this.closed; attempt++) {
          try {
            const { afterBridgeSeq } = await this.t.connect();
            this.pipeline.continueFrom(afterBridgeSeq);
            this.outbox.rewindAfter(afterBridgeSeq);
            this.log(first ? "connected, numbering from" : "reconnected, numbering from", this.pipeline.lastSeq + 1);
            return;
          } catch (e) {
            if (this.t.isSleeping(e)) throw new SleepingError("sleeping");
            if (this.t.isFatal(e)) return this.fatal();
            if (first && attempt === 0) this.log("connect failed, retrying:", errTag(e));
            await new Promise((r) => setTimeout(r, Math.min(15_000, 500 * 2 ** attempt)));
          }
        }
      } finally {
        this.handshaking = null;
      }
    })();
    return this.handshaking;
  }

  private fatal() {
    this.log("backend refused this bridge (forbidden); exiting");
    void this.agent?.stop(1000);
    this.d.onFatal?.();
  }

  /** Graceful shutdown: end the CLI, push what is queued (bounded), release resources. */
  async stop(drainMs = 5000) {
    if (this.closed) return;
    this.closed = true;
    this.unsubs.splice(0).forEach((u) => u());
    if (this.hb) clearInterval(this.hb);
    if (this.stallTimer) clearInterval(this.stallTimer);
    if (this.recovering) clearTimeout(this.recovering.timer);
    this.resize.stop();
    await Promise.all([this.agent?.stop(2000), this.sideChats.stop()]);
    this.pipeline.flushDelta();
    this.outbox.flushNow();
    await Promise.race([this.outbox.drained(), new Promise((r) => setTimeout(r, drainMs))]);
    this.outbox.stop();
    this.prs.stop();
    this.files?.stop();
    this.previewWatch.stop();
    this.services.stopAll();
    this.rpc.close();
    this.mcpProxy.close();
    this.previews.close();
    await this.t.close();
  }

  /** The build's services and Verification from configure (absent from an older server: none). */
  private setBuild(cfg: Extract<ToBridge, { t: "configure" }>) {
    this.services.set(cfg.services ?? []);
    this.verification = cfg.previewEnv ?? null;
    this.verificationSetup = cfg.repo && cfg.verificationSetup ? { repo: cfg.repo.fullName, command: cfg.verificationSetup } : null;
  }

  /** The Verification as the agent's context names it: none on a box without its variables (another plan, this Mac). */
  private verificationSummary(): VerificationSummary | null {
    const e = this.agentCtx?.env;
    if (!e) return null;
    const traces = /^box-/.test(e.SENTRY_ENVIRONMENT ?? "");
    const data = e.PREVIEW_ENV_DB_BRANCH ? (this.verification?.envVar ?? "DATABASE_URL") : null;
    return traces || data ? { data, traces } : null;
  }

  /** The `verification` rpc: the build's Verification and services, for candidate startup in the agent's MCP server. */
  private verificationContext() {
    return {
      verification: this.verification,
      setup: this.verificationSetup,
      services: this.services.list().map(({ name, command, cwd, port, state }) => ({ name, command, cwd, port, state })),
      workDir: this.cfg.workDir,
    };
  }

  /** Emit through the common transcript, independent of how each CLI reports MCP calls. */
  private askUser(params: unknown) {
    const request = questionRequest.safeParse(params);
    if (!request.success) {
      const issue = request.error.issues[0];
      throw new RpcError("invalid", `${issue.path.join(".") || "questions"}: ${issue.message}`);
    }
    const id = randomUUID();
    const transcript = new Transcript((raw) => this.pipeline.ingest(this.inputs.scrubDeep(raw)), this.redactor);
    transcript.toolUse({ id, name: QUESTION_TOOL, input: request.data });
    return { id };
  }

  /** The local RPC table (rpc.ts): what the git helper, the `dorks` CLI and the `gh` shim can ask of this process. */
  private rpcMethods(): RpcMethods {
    return {
      token: this.github.rpc,
      "token.reject": this.github.rejectRpc,
      ...this.prs.methods,
      ...this.previewRpc,
      ...this.inputs.methods,
      // self_connection stores a server's url, headers and env for the team: their secret references are filled here (the PreToolUse
      // hook leaves the dorks tools alone) and the backend seals the values (docs/self-config.md).
      self: async (params) => {
        const p = (params ?? {}) as Record<string, unknown>;
        const a = p.args && typeof p.args === "object" ? (p.args as Record<string, unknown>) : null;
        const filled =
          p.action === "connection" && a ? { ...p, args: { ...a, url: await this.inputs.fillRefs(a.url), headers: await this.inputs.fillRefs(a.headers), env: await this.inputs.fillRefs(a.env) } } : p;
        return this.previewRpc.self!(filled);
      },
      ...this.hooks.methods,
      ...this.services.methods,
      verification: () => this.verificationContext(),
      "question.ask": (params) => this.askUser(params),
    };
  }

  // ------------------------------------------------------------------ commands
  private onCommands(cmds: CommandEntry[]) {
    this.latest = cmds;
    this.process();
  }

  /** Walks the latest command snapshot. Idempotent: safe to call again after configure finishes. */
  private process() {
    for (const c of this.latest) {
      const parsed = commandFrame.safeParse(c.frame);
      if (!parsed.success) continue;
      const f = parsed.data;
      if (f.t === "user_message" || f.t === "notify") {
        if (this.acked.has(f.id) || this.resize.holding) continue; // held for a resize: left unacked, walked again at restore
        this.deliveries = this.deliveries
          .then(() => this.deliver(f.id, f.text, f.t === "notify" ? f : undefined, f.t === "user_message" ? f.context : undefined, f.held))
          .catch((e) => this.log("delivery failed:", errTag(e)));
        continue;
      }
      if (this.handled.has(c.cid)) continue;
      if (this.resizeCommand(c.cid, f)) continue;
      if (f.t === "interrupt") {
        // Not queued behind a long flush. While configure is still starting the agent there is nothing to interrupt yet, but
        // dropping it would lose the user's Stop: leave it pending, process() runs again when the agent is up.
        if (!this.agent?.alive && this.configuring > 0) continue;
        this.handled.add(c.cid);
        void this.interrupt(c.cid);
        continue;
      }
      this.handled.add(c.cid);
      if (f.t === "fetch_configure") this.configuring++; // counted from the moment it is queued, so a later interrupt in this snapshot defers
      if (f.t === "flush") this.flushing++;
      this.enqueue(() =>
        f.t === "fetch_configure" ? this.configureWithRetry(c.cid) : f.t === "flush" ? this.flushThenDeliver(c.cid, (f as { cid?: string }).cid ?? c.cid) : this.refreshToken(c.cid),
      );
    }
  }

  private enqueue(job: () => Promise<void>) {
    this.chain = this.chain.then(job).catch((e) => this.log("command failed:", errTag(e)));
  }

  /**
   * Whether a message must wait, left unacked: the commands are walked again when the agent is up or the job ends. A box that is
   * pausing takes no new turn, and a turn that starts after a configure runs on its configuration (a new model, say). A running
   * turn is steered at once: the configure waits for it to end.
   */
  private holdsDelivery(): boolean {
    const agent = this.agent;
    if (this.resize.holding || this.continuing) return true; // the box is being resized, or the agent is still being told what happened
    if (!agent?.alive || !agent.ready) return true; // not up yet (or dead): reprocessed after configure
    return this.flushing > 0 || (agent.idle && this.configuring > 0);
  }

  /**
   * A user turn for the agent: a `user_message`, or a `notify` (autonomy digest, already wrapped by the backend; written verbatim).
   * A message's `context` (the sender's time zone, locale, coarse location) goes after its text as one `<dorks-context>` line,
   * followed by any held worker reports (`held`) riding along with a user message to a coordinator.
   */
  private async deliver(id: string, text: string, notify?: { kinds: string[]; prs: PrRef[] }, context?: MessageContext, held?: string) {
    if (this.acked.has(id)) return;
    if (!this.written.has(id)) {
      if (this.holdsDelivery()) return;
      const agent = this.agent!;
      // A notify reaches a busy agent at once: a CI failure or a conflict found only when a long turn ends is minutes of work on a
      // broken branch. An agent that steers reads it at its next step, with a lead that says it came mid-turn; one that cannot steer
      // gets it at the next idle (left unwritten and unacked; the next idle walks the commands again).
      // The user's own message is steered in too, with a lead that has the agent answer it before it goes on (an agent that cannot
      // steer reads it after the turn, so without one).
      const steering = PROVIDERS[this.provider].capabilities.steering;
      const midTurn = !!notify && !agent.idle;
      if (midTurn && !steering) return;
      const unread = notify ? [] : this.unread;
      const body = [withContext(text, context), held].filter(Boolean).join("\n\n");
      try {
        // The user's own message steers at once; a notification is read at the agent's next step.
        await agent.sendUserMessage(agentText(body, !agent.idle && steering, !!notify, unread), { fromUser: !notify });
      } catch {
        return this.log("could not write message to the agent");
      }
      if (unread.length) this.keepUnread([]);
      this.written.add(id);
      this.persistWritten(id);
      this.recordDelivery(agent, text, notify, midTurn, held);
    }
    this.acked.add(id);
    this.pipeline.control({ t: "ack", id }, true);
  }

  /** Updates turn state and grounding evidence after a message or notify is written to the agent. */
  private recordDelivery(agent: AgentAdapter, text: string, notify: { kinds: string[]; prs: PrRef[] } | undefined, midTurn: boolean, held: string | undefined) {
    // Folded into the running turn, what the turn was started for still decides its Stop.
    if (!midTurn) {
      this.openTurn(agent, notify ? null : text);
      this.hooks.noteTurn(notify?.kinds ?? []);
      this.prFacts.reset(); // a new turn: PR facts read before it are not fresh
      this.turnEvidence.reset(text, !!notify); // a notification is other agents' words: claims
      if (held) this.turnEvidence.steered(held); // held worker reports are claims, not evidence
    } else this.turnEvidence.steered(held ? `${text}\n\n${held}` : text);
    if (notify) this.log(midTurn ? "notify steered:" : "notify delivered:", notify.kinds.join(",") || "-", notify.prs.map(prLabel).join(",") || "-"); // never the text
  }

  /** A turn starts: journaled first, so a death in the middle of it is found by whoever survives (turn-recovery.ts). */
  private openTurn(agent: AgentAdapter, text: string | null) {
    this.turns.open({ text: text ?? undefined, sessionId: agent.sessionId ?? this.lastSessionId ?? undefined });
    this.turnText = text;
  }

  private async interrupt(cid: string) {
    // No turn to stop (the session still reads working, say after a restart cut one short): no turn end will come to say so, so say it here.
    const idle = !this.agent?.alive || this.agent.idle;
    try {
      if (this.agent?.alive) this.keepUnread([...this.unread, ...(await this.agent.interrupt())]);
    } catch {
      this.log("interrupt could not be delivered");
    }
    this.pipeline.control({ t: "ack", id: cid }, true);
    // Asked again: a message written while the receipt was awaited (up to seconds) starts a turn this must not end.
    if (idle && (!this.agent?.alive || this.agent.idle)) this.pipeline.control({ t: "turn_idle" }, true);
  }

  private async fetchGithubToken() {
    const token = await this.t.ghToken(this.agentCtx?.env.GIT_AUTHOR_EMAIL ?? null);
    this.redactor.add(token);
    return token;
  }

  private async refreshToken(cid: string) {
    const token = await this.fetchGithubToken().catch(() => null);
    if (token) {
      this.github.set(token);
      this.log("github token refreshed");
    } else this.log("github token refresh failed; keeping the current one");
    this.pipeline.control({ t: "ack", id: cid }, true);
  }

  private async flush(cid: string, flushCid: string) {
    await this.sideChats.stop();
    if (this.agent?.alive && !(await this.agent.waitIdle(this.cfg.flushIdleWaitMs))) {
      // Still mid-turn after the grace period: stop the turn so the transcript is consistent before the box pauses.
      this.log("flush: agent still mid-turn, interrupting it");
      this.keepUnread([...this.unread, ...(await this.agent.interrupt().catch(() => []))]);
      await this.agent.waitIdle(this.cfg.flushInterruptWaitMs);
    }
    this.turns.close(); // the box pauses on purpose: a turn still open here was stopped, not lost
    this.pipeline.flushDelta();
    await this.persistSession();
    this.pipeline.control({ t: "ack", id: cid });
    this.pipeline.control({ t: "flushed", cid: flushCid }, true);
    if (!this.closed) this.sideChats.reopen(); // a pause can be cancelled while the bridge is flushing
  }

  /** A `checkpoint` or `restore` runs at once, not behind a configure or flush job: the box is about to stop, or is back. */
  private resizeCommand(cid: string, f: CommandFrame): boolean {
    if (f.t !== "checkpoint" && f.t !== "restore") return false;
    this.handled.add(cid);
    if (f.t === "checkpoint") void this.checkpoint(cid, f.direction, f.to);
    else this.restore(cid, f);
    return true;
  }

  /**
   * The box is about to stop for a resize: save the turn, hold new messages, say so. The agent is not interrupted and nothing waits for
   * it to be idle: the machine stops either way, and the session on disk is what the new machine resumes.
   */
  private async checkpoint(cid: string, direction: "grow" | "shrink", to: Checkpoint["to"]) {
    const agent = this.agent;
    // A turn that died of memory and waits for this very resize has no agent, but it is still a turn to carry on.
    const turn = (!!agent?.alive && !agent.idle) || !!this.recovering;
    try {
      const text = this.turnText ?? this.recovering?.turn.text;
      this.resize.checkpoint(direction, to, { turn, text: turn ? (text ?? undefined) : undefined, sessionId: agent?.sessionId ?? this.lastSessionId ?? undefined });
      this.pipeline.flushDelta();
      await this.persistSession();
    } catch (e) {
      this.log("checkpoint could not be saved:", errTag(e));
    }
    this.pipeline.control({ t: "ack", id: cid });
    this.pipeline.control({ t: "checkpointed", cid, turn }, true);
  }

  /** The resize ended on this machine, with this process alive: nothing was lost, so the held messages go on, with no continuation. */
  private restore(cid: string, f: { resized: boolean; size: Checkpoint["to"] }) {
    this.resize.restore(f.resized, f.size);
    this.pipeline.control({ t: "ack", id: cid }, true);
    this.retryInPlace(); // a dead turn that waited for this machine to move: it did not, so restart it here
    this.process();
  }

  /**
   * A bridge that starts on the machine a resize moved the box to: tell the agent its turn was cut short, before ready and before any
   * queued message. Written like a notification (not from the user), so the chat shows no bubble for it. `resumed`: the session is
   * on disk; without it the request is repeated in the prompt.
   */
  private continueAfterResize(agent: AgentAdapter, resumed: boolean) {
    const cp = this.found;
    this.found = null;
    if (!cp) return;
    // The turn the old machine's bridge left open is this one: a resize is no death, but one asked for because the turn died of
    // memory carries that death, and its count of restarts, across.
    const prior = this.interrupted;
    this.interrupted = null;
    this.turns.close();
    if (!cp.turn) return void this.resize.clear();
    const death = prior?.death;
    const text = cp.text ?? prior?.text;
    const grewToGB = MACHINE_MEMORY_GB[cp.to];
    const prompt = death ? recoveryPrompt({ text, step: cp.step?.command ?? prior?.step }, death, { includeText: !resumed, grewToGB }) : continuationPrompt(cp, !resumed);
    this.log("resize: continuing the turn on the new machine");
    if (death) this.pipeline.control({ t: "turn_recovered", death, attempt: prior?.attempts ?? 1, max: this.maxRecoveries, grewToGB }, true);
    this.carryOn(agent, prompt, { text, attempts: prior?.attempts ?? 0, death, step: death ? (cp.step?.command ?? prior?.step) : undefined }, () => this.resize.clear());
  }

  private get maxRecoveries() {
    return this.d.recovery?.max ?? MAX_RECOVERIES;
  }

  /**
   * Hands a turn that was cut short back to a fresh agent: `prompt` says what happened, written like a notification (the chat shows no
   * bubble for it), ahead of ready and of any queued message. The turn is open in the journal again from here, with its restarts counted.
   */
  private carryOn(agent: AgentAdapter, prompt: string, turn: Pick<OpenTurn, "text" | "attempts" | "death" | "step">, done: () => void = () => {}) {
    this.continuing = this.carryingOn = true;
    this.hooks.noteTurn([]);
    this.prFacts.reset();
    this.turnEvidence.reset(prompt, true);
    this.turnText = turn.text ?? null;
    this.turns.close();
    this.turns.open({ text: turn.text, sessionId: agent.sessionId ?? this.lastSessionId ?? undefined, attempts: turn.attempts, death: turn.death, step: turn.step });
    void agent
      .sendUserMessage(prompt)
      .catch(() => {
        this.carryingOn = false;
        this.log("could not write the continuation to the agent");
      })
      .finally(() => {
        done();
        this.continuing = false;
        if (!this.closed) this.process();
      });
  }

  // ------------------------------------------------------------------ a turn that died (turn-recovery.ts)
  /**
   * The turn the last bridge process died under, at this process's first configure. `working`: the Worker still holds the session as
   * mid-turn, so nothing ended the turn on purpose (a pause or a Stop would have moved it on). Without a file of its own (an older
   * bridge wrote none) a fresh bridge that is told a turn is running takes that turn for dead all the same.
   */
  private deadTurn(working: boolean | undefined, fresh: boolean): { turn: OpenTurn; death: TurnDeath } | null {
    const left = this.interrupted;
    this.interrupted = null;
    if (working !== true) {
      if (left) this.log("a turn was open when the last bridge stopped, but the worker is not mid-turn: it was stopped on purpose");
      this.turns.close();
      return null;
    }
    if (!left && !fresh) return null;
    const turn = left ?? { v: 1 as const, at: this.probes.now(), bootId: null, oomKills: null, attempts: 0 };
    this.turns.adopt(turn);
    return { turn, death: diagnose(turn, { how: "restart" }, this.probes) };
  }

  /** The agent died or hung under a running turn, with this bridge alive: restart it, on a bigger machine when memory did it, or give up. */
  private async turnDied(turn: OpenTurn, found: Finding, exit?: { code: number | null; stderrTail: string }) {
    if (this.closed || this.recovering) return;
    const death = diagnose(turn, found, this.probes);
    this.carryingOn = false;
    if (await this.recoverOrGiveUp(turn, death, exit)) return;
    this.retryInPlace({ turn: this.turns.current ?? turn, death });
  }

  /**
   * Decides about a dead turn before its agent is started again. True when there is nothing to start now: the turn was given up
   * (`agent_exited` with the death, which fails the session with the reason), or a bigger machine is on its way and the turn is
   * carried on there. False: restart the agent here and carry on.
   */
  private async recoverOrGiveUp(turn: OpenTurn, death: TurnDeath, exit?: { code: number | null; stderrTail: string }): Promise<boolean> {
    const step = nextStep(death, { max: this.maxRecoveries, canGrow: this.resize.canGrow });
    this.log("turn died:", death.cause, death.signal ?? "", death.kind ?? "", "after", death.attempts, "restart(s):", step); // never the command or the text
    recordDeath(this.cfg.stateDir, { at: this.probes.now(), death, action: step, bootId: this.probes.bootId(), sessionId: turn.sessionId, stderrTail: exit?.stderrTail.slice(-500) });
    if (step === "give_up") {
      this.turns.close();
      this.turnText = null;
      this.pipeline.control({ t: "agent_exited", code: exit?.code ?? null, stderrTail: exit?.stderrTail ?? "", ...(death.signal ? { signal: death.signal } : {}), death }, true);
      return true;
    }
    const next = this.turns.retry(death);
    if (step !== "grow") return false;
    // Memory killed it: the same machine would kill it again. The Worker's answer is a `checkpoint` command and a stop of this box;
    // the bridge that starts on the bigger one finds the checkpoint and this journal, and carries the turn on there.
    const reply = await this.resize.ask({ direction: "grow", reason: "oom_kill", detail: death.kind ?? death.step?.slice(0, 200), urgent: true }).catch(() => null);
    if (reply?.action !== "resizing" || this.closed) return false;
    this.log("turn died of memory: waiting for the bigger machine before restarting it");
    const timer = setTimeout(() => this.retryInPlace(), this.d.recovery?.growWaitMs ?? GROW_WAIT_MS); // the machine never moved
    timer.unref();
    this.recovering = { turn: next, death, timer };
    return true;
  }

  /** Restarts the agent on its session and has it carry the dead turn on. With no argument: the turn that waited for a grow. */
  private retryInPlace(dead: { turn: OpenTurn; death: TurnDeath } | null = this.recovering) {
    if (this.recovering) clearTimeout(this.recovering.timer);
    this.recovering = null;
    if (!dead || this.closed || !this.agentCtx || this.agent?.alive) return;
    const resume = this.resumableSession(this.provider, this.agentCtx.env, dead.turn.sessionId ?? null);
    this.startAgent(resume, []);
    this.carryOnAfterDeath(this.agent!, resume !== null, dead.turn, dead.death);
  }

  private carryOnAfterDeath(agent: AgentAdapter, resumed: boolean, turn: OpenTurn, death: TurnDeath) {
    this.log("restarting the dead turn, restart", turn.attempts, "of", this.maxRecoveries);
    this.pipeline.control({ t: "turn_recovered", death, attempt: turn.attempts, max: this.maxRecoveries }, true);
    this.carryOn(agent, recoveryPrompt(turn, death, { includeText: !resumed }), { text: turn.text, attempts: turn.attempts, death, step: turn.step });
  }

  /** A running turn whose agent wrote nothing for too long (turn-recovery.ts `stalled`): the agent is stopped and the turn restarted. */
  private checkStall() {
    const agent = this.agent;
    const turn = this.turns.current;
    if (!agent?.alive || agent.idle || !turn || this.recovering || this.resize.holding || this.continuing || this.closed) return;
    const r = this.d.recovery;
    if (!stalled({ now: this.probes.now(), lastOutputAt: this.lastOutputAt || turn.at, toolsRunning: this.toolsRunning.size, quietMs: r?.quietMs, toolMs: r?.toolMs })) return;
    this.log("the agent wrote nothing for too long: stopping it");
    this.agent = null;
    void agent
      .stop(2000)
      .catch(() => {})
      .then(() => this.turnDied(turn, { how: "stalled" }));
  }

  /** The CLI appends its transcript as it goes; make sure the OS has it (and the working tree) on disk before the box pauses. */
  private async persistSession() {
    const id = this.agent?.sessionId ?? this.lastSessionId;
    const transcripts = PROVIDERS[this.provider].transcripts;
    try {
      if (id && this.agentCtx && transcripts) {
        for (const f of transcripts(this.agentCtx.env, id)) {
          const fd = openSync(f, "r");
          try {
            fsyncSync(fd);
          } finally {
            closeSync(fd);
          }
        }
      }
    } catch {
      this.log("could not fsync the session transcript");
    }
    // Whole-fs flush, best effort (a missing binary is fine). It can take seconds on a box with many dirty pages, so the wait is
    // bounded: the transcript above is already fsynced, and a flush must not hang on unrelated writes.
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([new Promise<void>((r) => execFile("sync", () => r())), new Promise<void>((r) => (timer = setTimeout(r, this.cfg.flushSyncWaitMs)))]);
    clearTimeout(timer);
  }

  // ------------------------------------------------------------------ configure
  /** A transient failure fetching the config (network blip, action timeout) must not strand the command: retry it with backoff. */
  private async configureWithRetry(cid: string) {
    let retrying = false;
    try {
      await this.configure(cid);
      this.configAttempts.delete(cid);
    } catch (e) {
      retrying = true;
      const n = (this.configAttempts.get(cid) ?? 0) + 1;
      this.configAttempts.set(cid, n);
      const wait = Math.min(30_000, 500 * 2 ** (n - 1));
      this.log(`configure failed (${this.t.errorCode(e) ?? errTag(e)}), retrying in ${wait}ms`);
      // Keep `configuring > 0` across the backoff so queued user messages stay held instead of delivering to the old agent.
      const timer = setTimeout(() => {
        this.handled.delete(cid);
        this.configuring--;
        if (!this.closed) this.process();
      }, wait);
      timer.unref();
    } finally {
      if (!retrying) {
        this.configuring--;
        if (!this.closed) this.process(); // the messages held while it ran
      }
    }
  }

  private async flushThenDeliver(cid: string, flushCid: string) {
    try {
      await this.flush(cid, flushCid);
    } finally {
      this.flushing--;
      if (!this.closed) this.process();
    }
  }

  private async configure(cid: string) {
    const cfg = await this.t.configure();
    if (!cfg) return this.log("configure refused (the backend recorded why)");
    this.sideChats.reopen();
    this.redactor.add(cfg.ghToken);
    if (cfg.claudeFallbackToken) this.redactor.add(cfg.claudeFallbackToken);
    this.redactor.addAll(Object.values(cfg.env));
    const userMcp = userMcpServers(cfg.mcpServers ?? [], (name) => this.mcpProxy.urlFor(name));
    this.proxyOAuthServers(cfg.mcpServers ?? []);
    this.redactor.addAll(Object.values(userMcp.env));
    const provider = cfg.provider ?? "claude";
    const env = childEnv(this.d.baseEnv ?? process.env, cfg.env, this.log, this.runAs, provider === "claude" ? cfg.model : undefined);
    // Both before the agent starts, and alongside the repository's clone or fetch below: a new box waits on all three.
    const prepared = Promise.all([
      // Values the owner gave earlier in this session (a restart or a wake forgot them): known before the agent runs a tool again.
      this.inputs.refresh().catch((e) => this.log("could not fetch the inputs:", errTag(e))),
      // The owner's skills (docs/skills.md), so its first turn has them. Not in the key: the CLI reloads them. Never throws.
      this.syncSkills(provider, env, cfg.skills),
    ]);
    prepared.catch(() => {}); // awaited below; marked handled meanwhile (stopForRestart can wait out a whole turn)
    const key = agentKeyOf(cfg, provider);
    this.resize.configure(cfg.resize);
    this.handoff = cfg.handoff ?? null;
    if (this.agent?.alive && key === this.agentKey) {
      // Already running with this config (a reconnect re-sends configure): nothing to do but say so again.
      await prepared;
      this.github.set(cfg.ghToken);
      this.pipeline.control({ t: "ack", id: cid });
      if (this.agent.ready) this.sayReady(this.agent);
      return;
    }
    await this.stopForRestart();
    this.github.set(cfg.ghToken);
    this.preload(provider, env);
    // Whether the computer's Claude is signed in is a CLI start of its own: asked while the repository is cloned or fetched.
    const fallback = provider === "claude" && this.cfg.local && cfg.claudeFallbackToken ? this.claudeFallback(env, cfg.claudeFallbackToken) : null;
    const [dir] = await Promise.all([this.prepareDir(cid, cfg.repo), prepared]);
    if (dir === null) return;
    // What the session's changes are measured from (kept across restarts): taken before the agent can change anything.
    await this.live.start().catch((e) => this.log("live check: no starting trees:", errTag(e)));
    await fallback;
    env.DORKS_SOCK = this.rpc.sockPath; // how `dorks`, the gh shim and hooks (children of the CLI) find this process
    // The owner's MCP servers (Customize): the config file names them with `${DORKS_MCP_…}` references the CLI expands from this env.
    Object.assign(env, userMcp.env);
    this.userMcp = userMcp.config;
    this.agentCtx = { dir, env };
    this.setBuild(cfg);
    this.agentKey = key;
    this.provider = provider;
    this.agentConfig = cfg;
    this.role = crewRoleOf(cfg);
    this.dorkName = cfg.name;
    this.nameFrom = cfg.nameFrom ?? null;
    const resume = this.resumableSession(provider, env, cfg.resumeSessionId, !!cfg.handoff);
    const fresh = this.firstAgent;
    this.carryOnWithoutCheckpoint(cfg.resize?.carryOn);
    await this.startConfigured(cid, resume, cfg.working, fresh);
  }

  /** Not on the owner's computer, where the CLI is already on its disk. */
  private preload(provider: Provider, env: NodeJS.ProcessEnv) {
    if (!this.cfg.local) PROVIDERS[provider].preload?.(env, this.runAs);
  }

  /**
   * Starts the agent a configure asked for. A turn the last bridge process died under (the box restarted, or the bridge was
   * killed) is carried on or given up with its reason, never a silent idle. A resize's own checkpoint comes first: that stop was
   * planned.
   */
  private async startConfigured(cid: string, resume: string | null, working: boolean | undefined, fresh: boolean) {
    const dead = this.found ? null : this.deadTurn(working, fresh);
    if (dead && (await this.recoverOrGiveUp(dead.turn, dead.death))) {
      this.pipeline.control({ t: "ack", id: cid }, true);
      return;
    }
    this.startAgent(resume, []);
    if (dead) this.carryOnAfterDeath(this.agent!, resume !== null, this.turns.current ?? dead.turn, dead.death);
    else this.continueAfterResize(this.agent!, resume !== null);
    this.pipeline.control({ t: "ack", id: cid });
    this.process(); // messages that arrived before the agent was up, and interrupts deferred during configure
  }

  /**
   * No checkpoint of its own, but the Worker says the box was resized under a running turn (the old bridge could not save one):
   * carry on all the same, without the step or the text only a checkpoint knows. Only for the first agent this process starts.
   */
  private carryOnWithoutCheckpoint(carry: Pick<Checkpoint, "direction" | "to"> | undefined) {
    if (!this.found && carry && this.firstAgent) this.found = { v: 1, at: Date.now(), bootId: null, direction: carry.direction, to: carry.to, turn: true };
    this.firstAgent = false;
  }

  /**
   * A local dork's Claude Code signs in with the CLI's own login on the computer; when it has none (never signed in there, or signed
   * out), with the org's token the Worker sent, as a cloud box does. Checked on each start, so a later `/login` on the computer wins.
   */
  private async claudeFallback(env: NodeJS.ProcessEnv, token: string) {
    const loggedIn = await claudeLoggedIn(this.cfg.claudeBin, env);
    if (loggedIn !== false) return void (loggedIn === null && this.log("claude: could not read its login state; using its own login"));
    this.log("claude: no login on this computer; using the workspace's Claude sign-in");
    env.CLAUDE_CODE_OAUTH_TOKEN = token;
  }

  private async syncSkills(provider: string, env: NodeJS.ProcessEnv, skills: readonly SkillRef[] = []) {
    // Every agent reads this one directory: Claude Code's own, Codex's extra skills root, OpenCode's and Antigravity's skills folders.
    await syncSkills(
      { stateDir: this.cfg.stateDir, configDir: this.skillsParent(env), runAs: this.runAs, fetch: (n) => this.t.skill(n), fetchMany: (names) => this.t.skills(names), log: this.log },
      skills,
    );
  }

  /** The folder that holds `skills/`: the agent's Claude config dir in a sandbox, a folder of its own for a local dork (config.ts). */
  private skillsParent(env: NodeJS.ProcessEnv) {
    return this.cfg.skillsRoot ? join(this.cfg.skillsRoot, ".claude") : configDirOf(env);
  }

  /** The OAuth servers go behind the proxy; their saved headers stay out of the agent's env, but not out of the redactor. */
  private proxyOAuthServers(servers: readonly McpServerConfig[]) {
    const proxied = new Map<string, ProxyRoute>();
    for (const s of servers) {
      if (s.transport !== "http" || !s.oauth) continue;
      proxied.set(s.name, { url: s.url, headers: s.headers });
      this.redactor.addAll(Object.values(s.headers));
    }
    this.mcpProxy.set(proxied);
  }

  /**
   * Config changed (a new model, say): restart on the same session, but never mid-turn. Messages still steer the running turn; once it
   * is over they wait (deliver), so the next turn starts on the restarted agent.
   */
  private async stopForRestart() {
    const agent = this.agent;
    if (!agent) return;
    while (agent.alive) {
      if (!(await agent.waitIdle(60_000))) {
        this.log("configure: waiting for the turn to end before restarting");
        continue;
      }
      await this.deliveries; // one being written as the turn ended starts another turn: wait for that one too
      if (agent.idle) break;
    }
    this.lastSessionId = agent.sessionId ?? this.lastSessionId;
    await agent.stop();
    if (this.agent === agent) this.agent = null;
  }

  /** Clones the repo (or makes the bare workdir). On failure, acks the command, reports the agent as exited and returns null. */
  private async prepareDir(cid: string, repo: Parameters<typeof prepareRepo>[1] | null): Promise<string | null> {
    try {
      const gitCtx = { gitBaseUrl: this.cfg.gitBaseUrl, workDir: this.cfg.workDir, helper: helperCommand(...this.self, this.rpc.sockPath), log: this.log, env: this.d.baseEnv, runAs: this.runAs };
      return repo ? await prepareRepo(gitCtx, repo) : await prepareWorkDir(gitCtx);
    } catch (e) {
      const step = e instanceof SetupError ? e.step : "repo setup";
      this.log("repo setup failed:", step);
      this.pipeline.control({ t: "ack", id: cid });
      this.pipeline.control({ t: "agent_exited", code: null, stderrTail: `setup failed: ${step}` }, true);
      return null;
    }
  }

  /**
   * The session to resume. The backend remembers a session id, but the box may have been recreated without its disk: resuming would
   * fail and the user's message with it. Only resume what is really on disk (for an agent whose transcripts the bridge can see).
   */
  private resumableSession(provider: Provider, env: NodeJS.ProcessEnv, remembered: string | null, moved = false): string | null {
    // Moved from another runtime and not yet resumed there (the Worker forgot the old session, and sends a handoff): the session this
    // process remembers is the old CLI's, which the new one cannot open. It starts afresh, briefed with the handoff.
    if (moved && remembered === null) this.lastSessionId = null;
    const resume = this.lastSessionId ?? remembered;
    const transcripts = PROVIDERS[provider].transcripts;
    if (transcripts && resume && transcripts(env, resume).length === 0) {
      this.log("session transcript not found on this box, starting a fresh session");
      this.lastSessionId = null;
      return null;
    }
    return resume;
  }

  private startAgent(resume: string | null, resend: string[]) {
    const { dir } = this.agentCtx!;
    const host: AgentHost = {
      onRaw: (raw) => {
        const sid = agent.sessionId;
        if (sid) this.lastSessionId = sid;
        if (this.agent === agent) {
          // What a hung agent lacks: output, and results for the tool calls it made.
          this.lastOutputAt = this.probes.now();
          for (const t of toolUses(raw)) this.toolsRunning.add(t.id);
          for (const id of toolResults(raw)) this.toolsRunning.delete(id);
          if (isIdle(raw)) {
            this.toolsRunning.clear();
            this.turns.close();
          } else if (!agent.idle) {
            // Also a turn the agent started by itself (a background task finished): it can die like any other.
            if (!this.turns.current) this.turns.open({ text: this.turnText ?? undefined, sessionId: sid ?? undefined });
            else if (sid) this.turns.session(sid);
          }
        }
        const clean = this.inputs.scrubDeep(raw); // a secure input never reaches the transcript
        this.pipeline.ingest(clean);
        this.turnEvidence.note(clean);
        // A turn boundary: a notify held back while the agent was busy (see deliver) can go out now.
        if (isIdle(raw)) this.turnText = null;
        if (isIdle(raw) && this.agent === agent) {
          this.carryingOn = false;
          this.process();
        }
      },
      onExit: ({ code, signal, stderrTail, resumeMissing, pending }) => {
        const current = this.agent === agent;
        if (current) this.agent = null;
        if (resumeMissing) {
          // Raced the preflight (or the transcript was unreadable): retry once on a fresh session, replaying what it never answered.
          this.log("resume failed: no such conversation; starting a fresh session");
          this.lastSessionId = null;
          this.startAgent(null, pending);
          this.process(); // messages the doomed CLI never read
          return;
        }
        this.carryingOn = false;
        this.log("agent exited, code", code, signal ?? "");
        this.pipeline.closeOpenCalls(); // its calls (subagents too) end with it
        // Under a running turn: restart it and carry on (bounded), instead of failing the session on the first death.
        const turn = current ? this.turns.current : null;
        if (turn) return void this.turnDied(turn, { how: "exit", code, signal }, { code, stderrTail });
        this.pipeline.control({ t: "agent_exited", code, stderrTail, ...(signal ? { signal } : {}) }, true);
      },
      onReady: () => {
        this.sayReady(agent);
        this.process();
        this.name();
      },
      onIssue: (message) => this.pipeline.control({ t: "codex_issue", message: message.slice(0, 1000) }, true),
      control: (frame) => this.pipeline.control(frame, true),
      // Claude Code runs these as hooks; the other agents' turns, tool calls and sessions are seen on their streams, so the bridge calls
      // the hooks itself. Hooks fail open and log their own errors.
      turnFinished: async (sessionId, turn) => {
        const result = obj(await this.hooks.methods["hook.stop"]({ session_id: sessionId, ...turn }));
        return typeof result.reason === "string" ? result.reason : null;
      },
      // A push to the branch of a PR that already merged or closed is told to the agent at once (mid-turn, it steers when it can): these
      // agents have no hook that runs before a command (push-guard.ts).
      onShell: (command, output, cwd) => {
        void this.hooks.methods["hook.postToolUse"]({ tool_name: "Bash", tool_input: { command }, tool_response: { stdout: output } });
        void this.hooks
          .afterShell(command, cwd || dir)
          .then((warning) => (warning && this.agent === agent ? agent.sendUserMessage(warning) : undefined))
          .catch(() => this.log("could not tell the agent about its push to an ended PR"));
      },
      sessionContext: async () => {
        const out = obj(await this.hooks.methods["hook.sessionStart"]({}));
        const context = obj(out.hookSpecificOutput).additionalContext;
        return typeof context === "string" && context ? context : null;
      },
    };
    this.pipeline.closeOpenCalls(); // a previous agent's calls nothing will answer now
    const ctx = this.context(resume, host);
    const agent = PROVIDERS[this.provider].create(ctx);
    this.agent = agent;
    this.lastOutputAt = this.probes.now();
    this.toolsRunning.clear();
    this.watchFiles(dir);
    void this.hooks.turnBoundary(); // the verify gate judges each turn against the trees as they are now
    this.log("agent started", resume ? "(resuming a session)" : "(new session)");
    for (const text of resend) void agent.sendUserMessage(text).catch(() => this.log("could not resend a message to the new session"));
  }

  /**
   * `ready`, and `turn_idle` when the agent has no turn: the Worker only hears of a turn's end from the stream, and a fresh agent (this
   * bridge restarted, as an app update or a crash restarts it, perhaps under a turn) has none to end. Without it the session read
   * working until a turn the new agent never runs ended, and a Stop found nothing to stop.
   */
  private sayReady(agent: AgentAdapter) {
    this.pipeline.control({ t: "ready" }, true);
    if (agent.idle && !this.carryingOn) this.pipeline.control({ t: "turn_idle" }, true); // after a resize the agent is busy with the continuation
  }

  private context(resume: string | null, host: AgentHost): AgentContext {
    const { dir, env } = this.agentCtx!;
    return {
      cwd: dir,
      env,
      resumeSessionId: resume,
      runAs: this.runAs,
      redactor: this.redactor,
      log: this.log,
      host,
      configure: this.agentConfig!,
      bridge: this.cfg,
      self: this.self,
      sock: this.rpc.sockPath,
      userMcp: this.userMcp,
      skillsDir: join(this.skillsParent(env), "skills"),
      guidance: standingGuidance(this.role, !!this.cfg.local, undefined, this.dorkName, this.agentConfig?.instructions ?? null, this.agentConfig?.roster ?? null, this.cfg.runtime),
      backend: { getImage: (id) => this.t.getImage(id), codexToken: () => this.t.codexToken() },
    };
  }

  /** The repository's files for the composer's `@` menu: one watcher per working directory, kept across agent restarts. */
  private watchFiles(dir: string) {
    if (this.files && this.filesDir === dir) return;
    this.files?.stop();
    this.filesDir = dir;
    this.files = new FileWatcher({ dir, baseEnv: this.d.baseEnv ?? process.env, runAs: this.runAs, send: (l) => this.pipeline.control({ t: "files", ...l }, true) });
    this.files.start();
  }

  // ------------------------------------------------------------------ verify judge
  /** One answer from the small model beside the agent (agent.oneShot), for an agent with the verify gate. */
  private async judge(prompt: string, timeoutMs = JUDGE_TIMEOUT_MS): Promise<string | null> {
    if (!PROVIDERS[this.provider].capabilities.verifyGate) return null;
    return this.small(prompt, timeoutMs);
  }

  /** One answer from the small model beside the agent, whatever its provider (every adapter has oneShot); null past the timeout. */
  private async small(prompt: string, timeoutMs: number): Promise<string | null> {
    const agent = this.agent;
    if (!agent) return null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([agent.oneShot(prompt, timeoutMs), new Promise<null>((r) => (timer = setTimeout(() => r(null), timeoutMs)))]);
    } finally {
      clearTimeout(timer);
    }
  }

  // ------------------------------------------------------------------ yapgate
  /**
   * A long final answer, condensed beside the agent for the user to read first (condense.ts): sent as a `condensed` frame, which the
   * transcript keeps next to the agent's own text. Not for a crew worker, whose reader is its coordinator. Best effort: a failure, or
   * a rewrite that would lose something, leaves the answer as written.
   */
  private condense(answer: FinalAnswer) {
    const agent = this.agent;
    if (!agent || this.role === "worker" || !needsCondensing(answer.text)) return;
    void agent
      .oneShot(condensePrompt(answer.text), JUDGE_TIMEOUT_MS)
      .then((raw) => {
        const text = acceptCondensed(answer.text, raw);
        if (text) this.pipeline.control({ t: "condensed", messageId: answer.messageId, text }, true);
        this.log(text ? "condensed the final answer" : "kept the final answer as written");
      })
      .catch((e) => this.log("could not condense the final answer:", errTag(e)));
  }

  // ------------------------------------------------------------------ title
  /** Names the dork after its first message, beside the agent (never in its session). Best effort: a failure keeps the placeholder. */
  private name() {
    const message = this.nameFrom;
    const agent = this.agent;
    if (!message || this.naming || !agent) return;
    this.naming = true;
    this.nameFrom = null;
    void agent
      .oneShot(titlePrompt(message))
      .then((raw) => {
        const text = cleanTitle(raw ?? "");
        if (text) this.pipeline.control({ t: "title", text }, true);
        this.log(text ? "named the dork" : "title model gave no usable name");
      })
      .catch((e) => this.log("could not name the dork:", errTag(e)))
      .finally(() => {
        this.naming = false;
      });
  }

  // ------------------------------------------------------------------ dedupe journal
  private unreadFile() {
    return join(this.cfg.stateDir, "unread.json");
  }

  private loadUnread(): string[] {
    try {
      const v: unknown = JSON.parse(readFileSync(this.unreadFile(), "utf8"));
      return Array.isArray(v) ? v.filter((t): t is string => typeof t === "string") : [];
    } catch {
      return [];
    }
  }

  private keepUnread(texts: string[]) {
    if (!texts.length && !this.unread.length) return;
    this.unread = texts;
    if (texts.length) this.log("stop: kept", texts.length, "unread message(s) for the next one"); // never the text
    try {
      mkdirSync(this.cfg.stateDir, { recursive: true, mode: 0o700 });
      writeFileSync(this.unreadFile(), JSON.stringify(texts), { mode: 0o600 });
    } catch {
      /* kept in memory */
    }
  }

  private journal() {
    return join(this.cfg.stateDir, "messages.log");
  }

  private loadWritten(): Set<string> {
    try {
      return new Set(readFileSync(this.journal(), "utf8").split("\n").filter(Boolean).slice(-2000));
    } catch {
      return new Set();
    }
  }

  private persistWritten(id: string) {
    try {
      mkdirSync(this.cfg.stateDir, { recursive: true, mode: 0o700 });
      appendFileSync(this.journal(), `${id}\n`, { mode: 0o600 });
    } catch {
      /* in-memory dedupe still applies */
    }
  }
}

/** What a running agent was started with: a configure that changes any of it restarts the agent; one that matches is a reconnect. */
function agentKeyOf(cfg: Configure, provider: string): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        provider,
        cfg.codexModel,
        cfg.devinCredentials,
        cfg.claudeFallbackToken ?? null,
        cfg.model ?? null,
        cfg.effort ?? null,
        !!cfg.fast,
        !!cfg.codeMode,
        cfg.repo,
        Object.entries(cfg.env).sort(),
        cfg.mcpServers ?? [],
        crewRoleOf(cfg),
        cfg.mode, // absent (an older server) is code
        cfg.instructions ?? null, // part of its guidance, read when the agent starts
        cfg.roster ?? null, // the coordinator's model roster, part of its guidance too
      ]),
    )
    .digest("hex");
}
