import { CI_FIX_MAX_ATTEMPTS, NOTIFY_TAG, RESERVED_MCP_NAMES, type DorkWait, type McpServerConfig, type SubscriptionView } from "@dorks/shared";
import { BoxGit } from "./box-git";
import { freshImageCount, IMAGE_FILE, linkedPreviews, newestChange, staleImages, staleReason, unshownReason } from "./fresh-shots";
import { appendFileSync, chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HOOK_EVENTS, hookCommand, writeHookShim, type HookEvent } from "./hook-cli";
import { findPrUrls, inspectedPrs, prLabel, samePr, toRef, type SeenPr } from "./pr-ref";
import type { PrSubscriptions } from "./prs";
import { ackReason, askReason, brevityReason, handBackReason, tellReason } from "./guidance";
import { groundingCheck, onlyDelegated, unreactedReason, type TurnItem } from "./grounding";
import { prFactsReason, type PrFactsDeps } from "./pr-facts";
import { errTag, type Log } from "./redact";
import type { RpcMethods } from "./rpc";
import type { Identity } from "./runas";
import { commitTree, liveTestReason, rerunReason, treeFiles, treeState, type LiveChecks, type ServiceSummary, type Trees } from "./verify";
import { scanWork, type BranchPrStatus, type Finding } from "./work-scan";
import { PushGuard } from "./push-guard";
import { findPrOpens, prOpenOf, StackGate, type PrOpen } from "./stack-gate";
import { broadCommandReason } from "./test-guard";
import type { SecretInputs } from "./inputs";

// The bridge's side of the Claude Code hooks (docs/autonomy.md). Claude runs `dorks hook <event>` (hook-cli.ts), which forwards the hook's
// JSON input to the `hook.*` methods below and prints what they return:
//   Stop          the "done" gates: a change that never ran against the running software (verify.ts: recorded traffic against the
//                 exact working tree; a small model sets only how much testing it needs), and uncommitted or unpushed work, or a
//                 pushed branch without a PR; each blocks the stop once
//   PreToolUse    fills in secure inputs: a `{{secret:NAME}}` in a tool's input becomes the owner's value (inputs.ts)
//                 (for Bash, also blocks a `git push` to the branch of a PR that already merged or closed: push-guard.ts)
//   PostToolUse   redacts secure inputs from every tool's output (inputs.ts); for Bash, also backs up the gh shim: subscribes to PRs
//                 `gh pr create` printed, unsubscribes from ones `gh pr merge|close` ended
//   SessionStart  re-injects the subscribed PRs and how autonomy works after a start, resume or compaction
// A handler that throws answers nothing (Claude Code carries on as if the hook did not exist); `dorks hook` does the same when this
// process is unreachable.

/** Per-dork switches that ride on the `--settings` file: fast mode (the CLI's `fastMode`) and Code Mode. */
export interface SettingsFlags {
  fast?: boolean;
  codeMode?: boolean;
}

/** Where the bridge writes the settings it hands to `claude --settings`: one file per combination of flags, next to the hooks. */
export const settingsPath = (stateDir: string, f: SettingsFlags = {}) => join(stateDir, `claude-settings${f.fast ? "-fast" : ""}${f.codeMode ? "-code" : ""}.json`);

/**
 * The hooks as Claude Code settings. `--settings` is applied above the user's and the project's files, and hooks from every source
 * run, so the repo's own `.claude/settings.json` hooks still fire next to these. `dorks` is the bridge binary under its CLI role: run
 * through its absolute path so it does not depend on PATH inside the hook's shell.
 * `attribution` empty turns off the CLI's own Co-Authored-By / "Generated with Claude Code" lines on commits and PRs, on every machine:
 * flag settings sit above the user's and the repo's files, so neither can turn it back on.
 * Code Mode (Claude writes code that makes several tool calls in one step) is on only for a dork created with it: claude -p turns it on
 * only from the env block of --settings, and a session started in Code Mode can only be resumed with it on (and the reverse is fine).
 */
function claudeSettings(self: [node: string, cli: string], stateDir: string) {
  const run = (event: HookEvent) => [{ type: "command", command: hookCommand(self, event, stateDir), timeout: HOOK_EVENTS[event].timeoutS }];
  return {
    attribution: { commit: "", pr: "" },
    // The skill listing is in every request: the owner's skills (often 60+) with descriptions of up to 1,500 characters each. The first
    // 250 carry what a skill is for; the rest loads with the skill (docs/research/usage-limits.md).
    skillListingMaxDescChars: 250,
    hooks: {
      Stop: [{ hooks: run("stop") }],
      // Every tool: a secure input may be used by, or turn up in the output of, any of them.
      PreToolUse: [{ matcher: "*", hooks: run("pre-tool-use") }],
      PostToolUse: [{ matcher: "*", hooks: run("post-tool-use") }],
      SessionStart: [{ matcher: "startup|resume|compact", hooks: run("session-start") }],
    },
  };
}

/** No secrets in it, but the Claude user must be able to read it (the state dir is only traversable for them under privilege separation). */
export function writeClaudeSettings(stateDir: string, self: [string, string]) {
  writeHookShim(stateDir);
  // One file per combination, so fast mode and Code Mode ride on the one `--settings` flag next to the hooks.
  for (const fast of [false, true])
    for (const codeMode of [false, true]) {
      const file = settingsPath(stateDir, { fast, codeMode });
      const settings = { ...claudeSettings(self, stateDir), ...(fast ? { fastMode: true } : {}), ...(codeMode ? { env: { CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: "1" } } : {}) };
      writeFileSync(file, JSON.stringify(settings, null, 2) + "\n");
      chmodSync(file, 0o644);
    }
  return settingsPath(stateDir);
}

/** Where the bridge writes the MCP server config it hands to `claude --mcp-config`. */
export const mcpConfigPath = (stateDir: string) => join(stateDir, "claude-mcp.json");

/**
 * The `dorks` MCP server (mcp.ts) as a Claude Code MCP config: the bridge binary under its CLI role, run through its absolute path.
 * The socket goes in the server's own `env`, so the server finds the bridge without relying on what Claude Code passes down.
 * `user` adds the owner's servers from Customize (see `userMcpServers`); it never replaces `dorks`.
 */
export function claudeMcpConfig(self: [node: string, cli: string], sock: string, user: Record<string, unknown> = {}) {
  return { mcpServers: { ...user, dorks: { type: "stdio", command: self[0], args: [self[1], "dorks", "mcp"], env: { DORKS_SOCK: sock } } } };
}

/**
 * The owner's MCP servers (Customize) as Claude Code config entries, with every header and env value replaced by a `${DORKS_MCP_…}`
 * reference: the CLI expands those from its own environment, so the values reach the agent's environment (like any shared secret)
 * but never the config file on disk. The URL is a reference too, since hosted servers often put a key in it. `env` holds the values to add to the agent's environment.
 * An OAuth server points at `proxyUrl` instead (left out without one), so no token reaches the config or the environment.
 */
export function userMcpServers(servers: readonly McpServerConfig[], proxyUrl?: (name: string) => string): { config: Record<string, unknown>; env: Record<string, string> } {
  const config: Record<string, unknown> = {};
  const env: Record<string, string> = {};
  servers.forEach((s, i) => {
    if (RESERVED_MCP_NAMES.includes(s.name)) return;
    if (s.transport === "http" && s.oauth) {
      // Signed in with OAuth: the bridge's loopback proxy (mcp-proxy.ts) adds a current token and the server's headers.
      if (!proxyUrl) return;
      env[`DORKS_MCP_${i}_URL`] = proxyUrl(s.name); // a reference too: the path is the proxy's secret, and this file is world-readable
      config[s.name] = { type: "http", url: `\${DORKS_MCP_${i}_URL}` };
      return;
    }
    const refs = (values: Record<string, string>, kind: string) =>
      Object.fromEntries(
        Object.entries(values).map(([k, v], j) => {
          const name = `DORKS_MCP_${i}_${kind}${j}`;
          env[name] = v;
          return [k, `\${${name}}`];
        }),
      );
    if (s.transport === "http") env[`DORKS_MCP_${i}_URL`] = s.url; // hosted servers often carry a key in the URL
    config[s.name] =
      s.transport === "http" ? { type: "http", url: `\${DORKS_MCP_${i}_URL}`, headers: refs(s.headers, "H") } : { type: "stdio", command: s.command, args: s.args, env: refs(s.env, "E") };
  });
  return { config, env };
}

/** No secrets in it (the socket path is not one, user values are `${…}` references), but the Claude user must be able to read it. */
export function writeClaudeMcpConfig(stateDir: string, self: [string, string], sock: string, user: Record<string, unknown> = {}) {
  const file = mcpConfigPath(stateDir);
  writeFileSync(file, JSON.stringify(claudeMcpConfig(self, sock, user), null, 2) + "\n");
  chmodSync(file, 0o644);
  return file;
}

export interface HookDeps {
  workDir: string;
  stateDir: string;
  env: NodeJS.ProcessEnv;
  runAs: Identity | null;
  prs: Pick<PrSubscriptions, "list" | "subscribe" | "unsubscribe">;
  /** Pull request status for a pushed branch (see pr-lookup.ts); null when unknown. */
  prStatus: (repo: string, branch: string, timeoutMs?: number) => Promise<BranchPrStatus | null>;
  /** The build's services and their state (services.ts), for the SessionStart context and the verify gate. */
  services?: () => ServiceSummary[];
  /** The dork was moved here from another runtime (configure's `handoff`): what a new session is briefed with. */
  handoff?: () => string | null;
  /** The Verification on this box (dorks-cloud sessions on Teams), for the SessionStart context; null: none. */
  verification?: () => VerificationSummary | null;
  /** The live-test record (verify.ts): what changed, what ran. Without it the gate is off. */
  live?: LiveChecks;
  /** This session has a production-like environment to test in. */
  prodLike?: () => boolean;
  /** No live-test gate for this session (a crew coordinator, which writes no code). */
  skipVerify?: () => boolean;
  /** Secure inputs (docs/secure-inputs.md): filled into tool inputs, redacted from tool outputs. */
  inputs?: Pick<SecretInputs, "preToolUse" | "postToolUse">;
  /** The URLs this session opened in the user's Artifacts as running previews (previews.ts): a visual answer links one. */
  previews?: () => string[];
  /** Hold the final answer to the nerd's brevity budget and voice (guidance.ts, `brevityReason`, `tellReason`): a crew coordinator. */
  brevity?: () => boolean;
  /** Catch replies that tell the user to open or message another worker themselves (coordinators and peer workers). */
  checkHandBack?: () => boolean;
  /**
   * Hold the final answer's PR claims to what pr_status read this turn (pr-facts.ts): a crew coordinator. Null for anyone else.
   */
  prFacts?: () => PrFactsDeps | null;
  /**
   * Hold the final answer's other claims about the world to what this turn read (grounding.ts): a crew coordinator. `ask` is one call to
   * the small model beside the agent, null on a failure or a timeout. Null for anyone else.
   */
  grounding?: () => { turn: () => { ask: string; items: TurnItem[] }; ask: (prompt: string) => Promise<string | null> } | null;
  /**
   * No ship gate (unpushed work, a branch without a PR) for this session: a crew coordinator, which has no checkout and ships nothing.
   * A branch it fetched to read a worker's PR is not its work, and the gate made it write the user another message about it.
   */
  skipShip?: () => boolean;
  /** Grow on demand (resize/heavy.ts): called before a Bash command is allowed; resolves when it may run. Never denies. */
  beforeBash?: (command: string) => Promise<void>;
  /** Active durable waits for this worker (waits.ts): listed in SessionStart so compaction or restart never drops them from context. */
  waits?: () => Promise<DorkWait[] | null>;
  log: Log;
}

type HookInput = Record<string, unknown>;
type HookOutput = Record<string, unknown> | null;

const CREATES_PRS = /\bgh\b[^;&|\n]*\b(?:pr\s+create|stack\s+(?:submit|link))\b/;
const ENDS_PRS = /\bgh\b[^;&|\n]*\bpr\s+(?:merge|close)\b/;
/**
 * What gh prints on a successful close: "✓ Closed pull request owner/name#12 (title)". A merge ("✓ Squashed and merged pull request
 * …") keeps its subscription: the server's poller ingests the merge, which ends the subscription and starts following the ship.
 */
const ENDED = /\bclosed pull request ([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)#(\d{1,9})\b/gi;
const MAX_LISTED = 8;
const MAX_TITLE = 120;

const text = (v: unknown) => (typeof v === "string" ? v : "");
const asInput = (v: unknown): HookInput => (v && typeof v === "object" && !Array.isArray(v) ? (v as HookInput) : {});

export class HookService {
  private turnKinds: string[] = [];
  /** This turn called run_wait: it stops mid-task to sleep, and is woken to finish. */
  private waiting = false;
  /** PRs the agent was already reminded it could follow (`followHint`): once each per session. */
  private hinted = new Set<string>();
  /** The working trees when the last turn ended: what tells this turn's changes apart (fresh screenshots). Null until taken. */
  private baseline: Promise<Trees | null> | null = null;

  private pushGuard: PushGuard;
  private stackGate: StackGate;

  constructor(private d: HookDeps) {
    this.pushGuard = new PushGuard({ env: d.env, runAs: d.runAs, prStatus: d.prStatus, log: d.log });
    this.stackGate = new StackGate({ env: d.env, runAs: d.runAs, subs: () => d.prs.list(), prStatus: d.prStatus, log: d.log });
  }

  /** A turn ended and stays ended (or the agent just started): what comes next is judged against the trees as they are now. */
  turnBoundary(): Promise<unknown> {
    this.baseline = treeState(this.git()).catch(() => null);
    return this.baseline; // tests wait for it before changing the trees; the bridge does not need to
  }

  readonly methods: RpcMethods = {
    "hook.stop": (p) => this.run("stop", () => this.stop(asInput(p))),
    "hook.preToolUse": (p) =>
      this.run("pre-tool-use", async () => {
        const out = await this.preToolUse(asInput(p));
        // A command that is let through and needs a bigger machine asks for one before it starts (a denied one never runs).
        if (asInput(asInput(out).hookSpecificOutput).permissionDecision !== "deny" && asInput(p).tool_name === "Bash") await this.d.beforeBash?.(text(asInput(asInput(p).tool_input).command));
        return out;
      }),
    "hook.guard": (p) => this.run("guard", () => this.guard(asInput(p))),
    "hook.postToolUse": (p) => this.run("post-tool-use", () => this.postToolUse(asInput(p))),
    "hook.sessionStart": (p) => this.run("session-start", () => this.sessionStart(asInput(p))),
    // The gh shim, before a command that creates PRs: the same gate, for agents whose commands no PreToolUse hook sees (Codex).
    "hook.prGate": (p) =>
      this.run("pre-tool-use", async () => {
        const input = asInput(p);
        const argv = Array.isArray(input.argv) ? input.argv.filter((a): a is string => typeof a === "string") : [];
        const open = prOpenOf(argv);
        return { reason: await this.prGateAt(text(input.cwd) || this.d.workDir, open ? [open] : []) };
      }),
  };

  /** What the agent was last asked to do: the kinds of the `notify` turn just written to it (none for a user message). */
  noteTurn(kinds: string[]) {
    this.turnKinds = kinds;
    this.waiting = false;
  }

  noteWaiting() {
    this.waiting = true;
  }

  private git() {
    return { workDir: this.d.workDir, env: this.d.env, runAs: this.d.runAs };
  }

  private async run(event: HookEvent, handler: () => Promise<HookOutput>): Promise<HookOutput> {
    try {
      return await handler();
    } catch (e) {
      this.d.log(`hook ${event} failed:`, errTag(e));
      return null; // fail open
    }
  }

  // ------------------------------------------------------------------ Stop
  private async stop(input: HookInput): Promise<HookOutput> {
    // Claude Code is already continuing because an earlier Stop hook blocked: never block twice in a row.
    if (input.stop_hook_active === true) return this.allow();
    // What the final message itself gets wrong: unverified or false PR claims, a nerd's answer over its budget.
    const said = this.messageReasons(text(input.last_assistant_message));
    // The turn answering a `ready` notification is "ask the owner to merge", not "ship something". One that sleeps until a run ends is
    // not done either: the gates hold for the turn that finishes the work, and sending this one back would cost what sleeping saves.
    if (this.waiting || this.turnKinds.includes("ready")) {
      const m = await said;
      return m.text ? this.block(m.kinds.join(","), m.text) : this.allow();
    }

    const finalMessage = text(input.last_assistant_message);
    const trees = treeState(this.git()).catch(() => null);
    const turnFiles = this.changedThisTurn(trees).catch(() => [] as string[]);
    const changedAt = turnFiles.then((files) => newestChange(this.d.workDir, files));
    const stale = changedAt.then((at) => staleImages(finalMessage, at)).catch(() => [] as string[]);
    const verifying = trees
      .then((t) => (t ? this.liveTest("stop", t) : null))
      .catch((e) => {
        this.d.log("hook stop: live-test gate failed:", errTag(e));
        return null;
      });

    const subs = (await this.d.prs.list()) ?? [];
    const prStatus = async (repo: string, branch: string): Promise<BranchPrStatus | null> => {
      // Check GitHub live first so a PR merged or closed since the last poll is caught immediately.
      // Fall back to cached open subscriptions only when live lookup is unavailable.
      const live = await this.d.prStatus(repo, branch);
      if (live !== null) return live;
      return subs.some((s) => s.state === "open" && s.headRef === branch && s.repo.toLowerCase() === repo.toLowerCase()) ? { state: "open" } : null;
    };
    const found = this.d.skipShip?.() ? [] : await scanWork({ workDir: this.d.workDir, env: this.d.env, runAs: this.d.runAs, prStatus });

    // A condition is raised once. It is forgotten when it clears, so work that goes unpushed again later is raised again.
    const session = text(input.session_id);
    const raised = this.loadRaised(session);
    const present = new Set(found.map(conditionKey));
    const fresh = found.filter((f) => !raised.has(conditionKey(f)));
    this.saveRaised(session, [...raised].filter((k) => present.has(k)).concat(fresh.map(conditionKey)));
    const verify = [await verifying, this.rerun("stop")].filter(Boolean).join("\n\n") || null;
    const old = await stale;
    // A live-test reason already asks for a screenshot when one is missing; the preview link it does not ask for, so that still goes along.
    const shots = old.length ? staleReason(old.length) : await this.unshown(trees, turnFiles, changedAt, finalMessage, !!verify);
    const m = await said;
    if (!fresh.length && !verify && !shots && !m.text) return this.allow();

    // Test first, then screenshots, then ship, then cut: one block carries all, since the continuation it starts is never blocked again.
    const kinds = [...(verify ? ["verify"] : []), ...(shots ? [old.length ? "stale-screenshots" : "unshown"] : []), ...new Set(fresh.map((f) => f.kind)), ...m.kinds].join(",");
    return this.block(kinds, [verify, shots, fresh.length ? stopReason(fresh) : null, m.text].filter(Boolean).join("\n\n"));
  }

  /**
   * What the final message gets wrong, in the order it is told: a coordinator's PR, CI and merge claims checked against GitHub now
   * (a failed check lets the message through), then a nerd's answer over its budget (sent back to be cut, once: the rewrite stops
   * through stop_hook_active).
   */
  private async messageReasons(message: string): Promise<{ kinds: string[]; text: string | null }> {
    const { tooLong, acks, tells, asks, handBack } = this.voice(message);
    const [wrong, unsupported] = await Promise.all([this.prFacts(message), this.grounding(message)]);
    return {
      kinds: [
        ...(wrong ? ["pr-facts"] : []),
        ...(unsupported ? ["grounding"] : []),
        ...(tooLong ? ["brevity"] : []),
        ...(acks ? ["ack"] : []),
        ...(tells ? ["tells"] : []),
        ...(asks ? ["asks"] : []),
        ...(handBack ? ["handback"] : []),
      ],
      text: [wrong, unsupported, tooLong, acks, tells, asks, handBack].filter(Boolean).join("\n\n") || null,
    };
  }

  /**
   * A texting dork's reply against its voice (@dorks/shared dorkVoice.ts): over its budget (a turn that only handed the user's instruction
   * to a worker ends on an acknowledgement, held to the ack budget), a bare ack a reaction would carry or a hand-over that ended silent
   * with no reaction, AI tells, a closing "Want me to…?" about a step it could take itself (the owner wants it done, not offered), and
   * telling the user to open or message another worker themselves (checked for peer workers too).
   */
  private voice(message: string) {
    const handBack = this.d.brevity?.() || this.d.checkHandBack?.() ? handBackReason(message) : null;
    if (!(this.d.brevity?.() ?? false)) return { tooLong: null, acks: null, tells: null, asks: null, handBack };
    const turn = this.d.grounding?.()?.turn();
    const tooLong = brevityReason(message, { ack: !!turn && onlyDelegated(turn) });
    const acks = tooLong ? null : ackReason(message) || (turn ? unreactedReason(message, turn) : null);
    return { tooLong, acks, tells: tellReason(message), asks: askReason(message), handBack };
  }

  /** The message's claims that nothing this turn read supports (grounding.ts), or null; any failure or timeout lets it through. */
  private async grounding(message: string): Promise<string | null> {
    const g = this.d.grounding?.();
    if (!g || !message.trim()) return null;
    try {
      return await groundingCheck(message, g.turn(), g.ask);
    } catch (e) {
      this.d.log("hook stop: grounding check failed:", errTag(e));
      return null;
    }
  }

  /** What is wrong with the message's PR claims (pr-facts.ts), or null; any failure lets it through. */
  private async prFacts(message: string): Promise<string | null> {
    const deps = this.d.prFacts?.();
    if (!deps || !message.trim()) return null;
    try {
      return await prFactsReason(message, deps);
    } catch (e) {
      this.d.log("hook stop: PR facts check failed:", errTag(e));
      return null;
    }
  }

  /**
   * This turn changed files, the judge called the trees as they are now a visual change, and the final answer shows no image taken since
   * the turn's last change, or links none of the running previews this session opened: what to tell the agent. The user reviews visual
   * work by looking at it and clicking through it, so the screenshot and the preview's URL belong in the answer.
   */
  private async unshown(trees: Promise<Trees | null>, files: Promise<string[]>, changedAt: Promise<number>, message: string, linkOnly: boolean): Promise<string | null> {
    if (!this.d.live || this.d.skipVerify?.()) return null;
    try {
      const [t, f, at] = await Promise.all([trees, files, changedAt]);
      if (!t || !f.some((x) => !IMAGE_FILE.test(x)) || !this.d.live.isVisual(t)) return null;
      const image = freshImageCount(message, at) > 0;
      const previews = this.d.previews?.() ?? [];
      if (image ? !previews.length || linkedPreviews(message, previews).length > 0 : linkOnly) return null;
      return unshownReason({ image, previews });
    } catch {
      return null;
    }
  }

  private block(kinds: string, reason: string): HookOutput {
    this.d.log("hook stop: blocked for", kinds);
    // One line per bounce-back (when, which gates, how long the instruction is), so what the gates cost is counted from the box:
    // each is one more model call on the whole context. docs/research/usage-limits.md says how to read it.
    try {
      appendFileSync(join(this.d.stateDir, "stop-blocks.jsonl"), JSON.stringify({ at: Date.now(), kinds: kinds.split(","), chars: reason.length }) + "\n");
    } catch {
      /* a log that cannot be written never changes the stop */
    }
    return { decision: "block", reason };
  }

  /** The stop goes through: the next turn's changes are told apart from the trees as they are now. */
  private allow(): null {
    this.waiting = false;
    void this.turnBoundary();
    return null;
  }

  /**
   * The live-test gate (verify.ts) for the trees given: null when the change ran (or needs no run), else what to tell the agent. Once
   * per state of the trees: the same unchanged trees are not sent back twice. `only`: the checkouts to look at (a PR's, a push's).
   */
  private async liveTest(at: "stop" | "pr" | "push" | "pushed", trees: Trees, only?: string[]): Promise<string | null> {
    const live = this.d.live;
    if (!live || this.d.skipVerify?.()) return null;
    const prodLike = this.d.prodLike?.() ?? false;
    const out = await live.check(trees, { only, prodLike });
    if (out.ok || out.asked) return null;
    this.d.log(`hook ${at}: live test needed (${out.tier})`);
    return liveTestReason(at, out, this.d.services?.() ?? [], prodLike);
  }

  /**
   * The last candidate verification ended blocked or failed and no later run passed: what to tell the agent, once per run. `repo`: only a
   * run of that checkout (the PR gate's).
   */
  private rerun(at: "stop" | "pr", repo?: string): string | null {
    const live = this.d.live;
    if (!live || this.d.skipVerify?.()) return null;
    const run = live.unresolvedRun(repo);
    if (!run) return null;
    this.d.log(`hook ${at}: verification ${run.id} ended ${run.outcome}, asking for another run`);
    return rerunReason(at, run);
  }

  /** The files this turn changed, relative to the work directory; none when the turn's starting trees are missing. */
  private async changedThisTurn(now: Promise<Trees | null>): Promise<string[]> {
    const [before, after] = await Promise.all([this.baseline ?? Promise.resolve(null), now]);
    if (!before || !after) return [];
    const out: string[] = [];
    for (const [dir, to] of after) {
      const from = before.get(dir);
      if (!from || from === to) continue;
      const rel = dir.startsWith(this.d.workDir) ? dir.slice(this.d.workDir.length).replace(/^\/+/, "") : dir;
      for (const f of await treeFiles(this.git(), dir, from, to)) out.push(rel ? `${rel}/${f}` : f);
    }
    return out;
  }

  private raisedFile() {
    return join(this.d.stateDir, "stop-gate.json");
  }

  /** The conditions already raised in this session. Persisted, because the bridge restarts whenever the box wakes from a pause. */
  private loadRaised(session: string): Set<string> {
    try {
      const saved = JSON.parse(readFileSync(this.raisedFile(), "utf8")) as { session?: unknown; raised?: unknown };
      if (saved.session === session && Array.isArray(saved.raised)) return new Set(saved.raised.filter((k): k is string => typeof k === "string"));
    } catch {
      /* none yet, or unreadable: nothing was raised */
    }
    return new Set();
  }

  private saveRaised(session: string, raised: string[]) {
    try {
      writeFileSync(this.raisedFile(), JSON.stringify({ session, raised }), { mode: 0o600 });
    } catch {
      this.d.log("hook stop: could not save the raised conditions"); // in the worst case the next wake raises them once more
    }
  }

  // ------------------------------------------------------------------ PreToolUse
  /**
   * The PR gate: opening a PR (`gh pr create`, `gh stack submit`) is where a change is checked. A repository whose working tree never
   * ran is sent back once per state of its tree with what to test; the next try goes through (the PR's server-side check still sees it).
   * Null: let it open.
   */
  private async prGate(command: string, cwd: string): Promise<string | null> {
    return command && CREATES_PRS.test(command) ? this.prGateAt(cwd, findPrOpens(command)) : null;
  }

  /** The repository at `cwd`, or null outside one. */
  private async repoAt(cwd: string): Promise<string | null> {
    return (await new BoxGit(this.d.env, this.d.runAs).read(["rev-parse", "--show-toplevel"], cwd))?.trim() || null;
  }

  /**
   * The PR gate for the repository at `cwd` (also the gh shim's `hook.prGate`, for agents without a PreToolUse hook: Codex). The stack
   * gate first (stack-gate.ts: no hand-made chains, no PRs that conflict with each other side by side), then the live test.
   */
  private async prGateAt(cwd: string, opens: PrOpen[] = []): Promise<string | null> {
    for (const open of opens) {
      const stacked = await this.stackGate.beforeOpen(open, cwd);
      if (stacked) return stacked;
    }
    const dir = await this.repoAt(cwd);
    if (!dir) return null;
    const trees = await treeState(this.git());
    const untested = trees.has(dir) ? await this.liveTest("pr", trees, [dir]) : null;
    return [untested, this.rerun("pr", dir)].filter(Boolean).join("\n\n") || null;
  }

  /** Why a slow whole-suite or whole-workspace check is not run, with the targeted command (test-guard.ts). A failure lets it run. */
  private async slowCheck(command: string, cwd: string): Promise<string | null> {
    if (!command) return null;
    const git = new BoxGit(this.d.env, this.d.runAs);
    return broadCommandReason(command, cwd, (args, dir) => git.read(args, dir, 3_000)).catch((e) => {
      this.d.log("hook pre-tool-use: slow-check guard failed:", errTag(e));
      return null;
    });
  }

  /** The slow-check guard alone, for agents whose other gates the bridge runs from their streams (Codex, Antigravity). */
  private async guard(input: HookInput): Promise<HookOutput> {
    const command = input.tool_name === "Bash" ? text(asInput(input.tool_input).command) : "";
    const slow = await this.slowCheck(command, text(input.cwd) || this.d.workDir);
    return slow ? { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: slow } } : null;
  }

  private async checkPushGuard(command: string, cwd: string) {
    if (!command) return null;
    return this.pushGuard.check(command, cwd).catch((e) => {
      this.d.log("hook pre-tool-use: push guard failed:", errTag(e));
      return null;
    });
  }

  private async preToolUse(input: HookInput): Promise<HookOutput> {
    const command = input.tool_name === "Bash" ? text(asInput(input.tool_input).command) : "";
    const cwd = text(input.cwd) || this.d.workDir;
    const pre = (out: Record<string, unknown>) => ({ hookSpecificOutput: { hookEventName: "PreToolUse", ...out } });
    const broad = await this.slowCheck(command, cwd);
    if (broad) return pre({ permissionDecision: "deny", permissionDecisionReason: broad });
    // The guard fails open on its own: a bug in it must not cost the secure inputs their fill-in.
    const [filled, push] = await Promise.all([this.d.inputs?.preToolUse(input) ?? null, this.checkPushGuard(command, cwd)]);
    const remind =
      push?.action === "block"
        ? null
        : await this.prGate(command, cwd).catch((e) => {
            this.d.log("hook pre-tool-use: PR gate failed:", errTag(e));
            return null;
          });
    if (remind) return pre({ permissionDecision: "deny", permissionDecisionReason: remind });
    const unverified = push && push.action !== "block" ? await this.pushLiveTest(command, cwd, false) : null;
    if (unverified) return pre({ permissionDecision: "deny", permissionDecisionReason: unverified });
    if (push?.action === "block") return pre({ permissionDecision: "deny", permissionDecisionReason: push.reason });
    // A push that makes one of the chat's open PRs conflict with another goes through, with a word about stacking them.
    const clash = push ? await this.pushClash(command, cwd, false) : null;
    const note = [push?.action === "warn" ? push.message : null, clash].filter(Boolean).join("\n\n");
    if (note) {
      const spec = asInput(asInput(filled).hookSpecificOutput);
      if (spec.permissionDecision === "deny") return filled;
      return pre({ ...spec, hookEventName: "PreToolUse", additionalContext: note });
    }
    return filled ?? null;
  }

  /**
   * For agents with no pre-run hook (Codex, OpenCode, Antigravity), right after a shell command finished: when it pushed to the branch
   * of a PR that already merged or closed, what to tell the agent now. Never throws.
   */
  async afterShell(command: string, cwd = this.d.workDir): Promise<string | null> {
    const ended = await this.pushGuard.afterPush(command, cwd).catch((e) => {
      this.d.log("push guard (after push) failed:", errTag(e));
      return null;
    });
    if (ended) return ended;
    const untested = await this.pushLiveTest(command, cwd, true);
    const clash = await this.pushClash(command, cwd, true);
    return [untested, clash].filter(Boolean).join("\n\n") || null;
  }

  /** A push to open PRs' branches that makes one conflict with another open PR of the chat: what to tell the agent (stack-gate.ts). Never throws. */
  private async pushClash(command: string, cwd: string, ran: boolean): Promise<string | null> {
    const targets = await this.pushGuard.openPrPushes(command, cwd, ran).catch(() => []);
    return targets.length ? this.stackGate.afterPush(targets) : null;
  }

  /**
   * A push to an open PR's branch moves it to another commit: one whose tree never ran is sent back once per state, like the PR gate.
   * `ran`: the push already happened (agents without a pre-run hook). Never throws.
   */
  private async pushLiveTest(command: string, cwd: string, ran: boolean): Promise<string | null> {
    if (!command || !this.d.live || this.d.skipVerify?.()) return null;
    try {
      const open = await this.pushGuard.openPrPushes(command, cwd, ran);
      const dir = open.length ? await this.repoAt(cwd) : null;
      for (const t of dir ? open : []) {
        const tree = t.sha ? await commitTree(this.git(), dir!, t.sha) : null;
        const reason = tree ? await this.liveTest(ran ? "pushed" : "push", new Map([[dir!, tree]]), [dir!]) : null;
        if (reason) return reason;
      }
    } catch (e) {
      this.d.log("hook: live test on push failed:", errTag(e));
    }
    return null;
  }

  // ------------------------------------------------------------------ PostToolUse
  private async postToolUse(input: HookInput): Promise<HookOutput> {
    const redacted = this.d.inputs?.postToolUse(input) ?? null;
    if (input.tool_name !== "Bash") return redacted; // null: nothing changes what the agent sees of the tool result
    await this.followPrs(input);
    const hint = await this.followHint(input).catch((e) => {
      this.d.log("hook: follow hint failed:", errTag(e));
      return null;
    });
    if (!hint) return redacted;
    const out = asInput(redacted?.hookSpecificOutput);
    return { hookSpecificOutput: { ...out, hookEventName: "PostToolUse", additionalContext: hint } };
  }

  /**
   * The agent looked at a PR this chat does not follow (`gh pr checks 111`, `gh pr view <url>`): a one-line reminder that it may
   * subscribe, so the PR shows in the user's panel and its events reach the chat responsible for it. Once per PR per session; the
   * agent judges whether the PR relates to the chat's work.
   */
  private async followHint(input: HookInput): Promise<string | null> {
    const command = text(asInput(input.tool_input).command);
    const seen = inspectedPrs(command, toolOutput(input.tool_response)).filter((p) => !this.hinted.has(seenKey(p)));
    if (!seen.length) return null;
    const known = await this.d.prs.list();
    if (!known) return null; // the list has not loaded: no hint rather than a wrong one
    const fresh = seen.filter((p) => !known.some((s) => s.number === p.number && (!p.repo || s.repo.toLowerCase() === p.repo.toLowerCase())));
    for (const p of seen) this.hinted.add(seenKey(p));
    if (!fresh.length) return null;
    const names = fresh.map((p) => (p.repo ? prLabel({ repo: p.repo, number: p.number }) : `#${p.number} (this repository)`)).join(", ");
    return (
      `You are not subscribed to ${names}. If it relates to this chat's work (the user asked about it, you are checking it for them, your work depends on it), ` +
      "subscribe now with `pr_subscribe` (or `dorks pr sub owner/name#n`) without asking: it shows in the user's side panel and you can follow it. Skip it if it only came up in passing."
    );
  }

  private async followPrs(input: HookInput): Promise<void> {
    const command = text(asInput(input.tool_input).command);
    const creates = CREATES_PRS.test(command);
    const ends = ENDS_PRS.test(command);
    if (!creates && !ends) return; // every Bash call passes through here: no waiting on the subscription list for the ones that do not matter
    const output = toolOutput(input.tool_response);
    const known = await this.d.prs.list();

    if (creates) {
      // The shim normally got there first; subscribing is idempotent, but skipping what is already listed saves the round trip.
      for (const ref of findPrUrls(output)) if (!known?.some((s) => samePr(s, ref))) await this.d.prs.subscribe(ref, "auto");
    }
    if (ends) {
      for (const m of output.matchAll(ENDED)) {
        const ref = toRef(m[1], m[2]);
        if (ref && known?.some((s) => samePr(s, ref))) await this.d.prs.unsubscribe(ref);
      }
    }
  }

  // ------------------------------------------------------------------ SessionStart
  private async sessionStart(input: HookInput): Promise<HookOutput> {
    const [subs, waits] = await Promise.all([this.d.prs.list(), this.d.waits?.().catch(() => null) ?? Promise.resolve(null)]);
    this.d.log("hook session-start: described", subs?.length ?? "no", "subscriptions");
    const context = sessionContext(subs, this.d.services?.() ?? [], this.d.verification?.() ?? null, waits ?? []);
    // A handoff from the runtime it ran on before goes to a session that starts afresh (Claude Code's `startup`; the other agents
    // ask only for a new session or after a compaction, with no source), never to one resumed with its history.
    const handoff = !input.source || input.source === "startup" ? this.d.handoff?.() : null;
    return { hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: handoff ? `${context}\n\n${handoff}` : context } };
  }
}

const seenKey = (p: SeenPr) => `${(p.repo ?? "").toLowerCase()}#${p.number}`;
const conditionKey = (f: Finding) => `${f.kind}\t${f.dir}\t${f.branch}`;

/** The Bash tool's result as one string: `{ stdout, stderr, … }`, or a plain string in older versions. */
function toolOutput(response: unknown): string {
  if (typeof response === "string") return response;
  const r = asInput(response);
  return `${text(r.stdout)}\n${text(r.stderr)}`;
}

export function stopReason(found: Finding[]): string {
  const lines = found.slice(0, MAX_LISTED).map((f) => `- ${f.repo ?? "repository"} at ${f.dir}, branch ${f.branch}: ${f.detail}`);
  if (found.length > MAX_LISTED) lines.push(`- and ${found.length - MAX_LISTED} more (see \`git branch -vv\` in your repositories)`);
  return [
    "Do not stop yet: work in this box has not reached GitHub, and every change you make here ships as a pull request.",
    ...lines,
    "",
    "The user has authorized you to commit, push and open pull requests for your work in this box: do not stop to ask whether to. For each of them, now:",
    "1. Validate locally first: the fast checks for what you changed (typecheck, lint, the unit tests that cover it), using the scripts the repo defines, and fix what fails. Leave slow suites (end-to-end, browser, full integration) to CI when the repo's CI runs them.",
    "2. Commit what is uncommitted, on a new branch if you are on the default branch (follow the repo's branching rules).",
    "3. Push the branch (`git push -u origin <branch>`).",
    "4. Open a pull request with `gh pr create` (`gh stack submit --auto --open` for a stack: work that builds on, or touches the same code as, another of your PRs is stacked on it, never opened on its branch by hand), ready for review, never as a draft (no `--draft`) unless the user asked for drafts; mark one ready (`gh pr ready`) when the user asks. Or push to the PR it belongs to. If a branch's PR is already merged or closed, create a new branch from the latest default branch, cherry-pick your new commits onto it, push, and open a new PR. That subscribes you to it, so CI results, reviews and conflicts wake you up.",
    "5. Skip a change only if the user told you not to open a PR for it, or it is scratch output that does not belong in the repo (then delete it or leave it and say so). Being unsure whether the user wants a PR is not a reason: open it.",
  ].join("\n");
}

function describe(s: SubscriptionView) {
  const parts = [`CI ${s.ci}`, `review ${s.review}`, s.mergeable === false ? "has merge conflicts" : s.mergeable === true ? "mergeable" : "mergeability unknown"];
  if (s.state !== "open") parts.push(s.state);
  if (s.status === "stalled") parts.push(`STALLED after ${s.ciFixAttempts}/${CI_FIX_MAX_ATTEMPTS} CI fix attempts: a human has to act, do not retry`);
  else if (s.ciFixAttempts > 0) parts.push(`CI fix attempts ${s.ciFixAttempts}/${CI_FIX_MAX_ATTEMPTS}`);
  if (s.lead === false)
    parts.push(`WATCHING: ${s.leadChat?.title ? `the chat "${s.leadChat.title.replace(/\s+/g, " ").trim().slice(0, MAX_TITLE)}"` : "another chat"} is responsible for it, so it does not wake you`);
  const title = s.title?.replace(/\s+/g, " ").trim().slice(0, MAX_TITLE); // anyone can set a PR's title: keep it to one line of bounded length
  return `- ${prLabel(s)}${title ? ` "${title}"` : ""}: ${parts.join(", ")}`;
}

/** What the Verification gives this box: its database is a branch of scrubbed production, its services report to its own Sentry environment. */
export type VerificationSummary = { data: string | null; traces: boolean };

export function verificationLine(t: VerificationSummary): string {
  const has = [
    t.data ? `${t.data} is a branch of scrubbed production, yours alone (migrate and write freely; it is deleted with the box)` : null,
    t.traces ? "services you start report to Sentry under this box's own environment (`telemetry_query`: errors, spans, p95 and queries per route)" : null,
  ].filter(Boolean);
  return (
    `- Verification: ${has.length ? `${has.join("; ")}. ` : ""}` +
    "Use verification_start for changes that need production-like data or runtime. Exercise the candidate through its verification URL, then use verification_finish to record expected behavior, observed behavior, and evidence. " +
    "The verification skill (skill://verification/SKILL.md) covers startup, isolation and evidence."
  );
}

function describeWait(w: DorkWait): string {
  const due = w.kind === "timer" && w.dueAt ? ` (due ${new Date(w.dueAt).toISOString()})` : "";
  const note = w.note ? ` — next: ${w.note}` : "";
  return `- [${w.id}] ${w.kind}: ${w.label}${due}${note}`;
}

/** `subs` is null when the backend has not answered yet. */
function sessionContext(subs: SubscriptionView[] | null, services: ServiceSummary[] = [], verification: VerificationSummary | null = null, waits: DorkWait[] = []): string {
  return [
    subs === null
      ? "Pull requests you are subscribed to: could not be loaded just now; call the `pr_list` tool (or run `dorks pr list`)."
      : subs.length
        ? ["Pull requests you are subscribed to:", ...subs.map(describe)].join("\n")
        : "You are not subscribed to any pull requests yet.",
    ...(waits.length ? ["", "Active durable waits (you will be woken automatically when each completes; manage with `wait_list` / `wait_cancel`):", ...waits.map(describeWait)] : []),
    "",
    "How autonomy works here:",
    `- You are woken by turns wrapped in <${NOTIFY_TAG}> tags when a PR you are subscribed to needs action (CI failures, review feedback, comments, conflicts, base branch changes, deploy verification, ship failures). Status-only updates (green/ready, plain approvals, merges and closes) are held quietly and delivered with your next turn instead of waking you. They come from the system, not from the user: act on them.`,
    "- Open pull requests ready for review, never as drafts, unless the user asked for drafts. When the user asks you to, mark a draft ready with `gh pr ready`.",
    "- Changes that build on each other or touch the same code go in one GitHub stack (`gh stack`), never side by side and never as a PR opened by hand on another PR's branch (`gh pr create --base <that branch>` is refused): `gh stack link --open <bottom branch> <top branch>` turns branches or open PRs into one, `gh stack init` then `gh stack submit --auto --open` starts one. The stacks skill (skill://stacks/SKILL.md) covers the rest. A new PR or a push that conflicts with another of your open PRs is pointed out once.",
    "- `gh pr create` subscribes you to the new PR. The `pr_subscribe`, `pr_unsubscribe` and `pr_list` tools of the dorks MCP server (or `dorks pr sub <pr>`, `dorks pr unsub <pr>`, `dorks pr list` in a shell) manage subscriptions (<pr> is a URL or owner/name#12).",
    "- When the conversation turns to a PR you are not subscribed to and it relates to this chat's work (the user asks about it or whether to merge it, you check its CI or diff, it is in your stack or your work depends on it), subscribe to it with `pr_subscribe` without asking. It then shows in the user's side panel. Skip PRs that only come up in passing.",
    "- Several chats may follow one PR, but only the one responsible for it is woken about it; the others watch (`pr_list` marks them WATCHING). Leave a watched PR to its chat: don't push to it or answer its reviews unless the user asks. When the user wants this chat to take it over, call `pr_subscribe` with `lead: true`.",
    "- When the user asks for a preview or you start a web server they should see, open it in Artifacts with `preview_show` once the port answers. If `service_start` already returned an Artifacts URL, use that. Share the returned URL after it opens. If opening it fails, report the error and say the preview is unavailable.",
    "- After one of your PRs merges, the server follows it to production. A `deployed` event asks you to check the change on the live URL and report with the `ship_verify` tool; a `ship_failed` event asks for a fix-forward or revert PR. Never deploy or roll back yourself.",
    "- Proof is recorded: exercise what changed through a `service_start` port (a CLI as a `service_start` command without a port) and share visual changes with `screenshot_share`. Only that record counts, against your exact working tree: a server started by hand, unit tests, e2e suites, mocks and a typecheck do not. A change that never ran, or a visual change with no screenshot, is sent back at stop and before its PR; a visual answer that does not link its preview is sent back at stop.",
    ...(services.length
      ? [
          `- This box has prebuilt services, installed and warmed but not running: ${services.map((s) => `${s.name}${s.port ? ` (port ${s.port}${s.preview ? ", UI" : ""})` : ""}`).join(", ")}. Start one with the dorks \`service_start\` tool when you need it (a warm start takes seconds; \`screenshot_share\` on a UI's port starts it too); it waits until it listens and shows a UI as a preview. \`service_logs\` and \`service_stop\` do the rest.`,
        ]
      : []),
    ...(verification ? [verificationLine(verification)] : []),
    '- When the user tells you in this chat to merge a PR ("merge the release PR"), that is their approval: merge it yourself with `gh pr merge` (the repo\'s allowed method) once it can merge, and say so. Do not ask again.',
    "- Otherwise, when a PR is ready to merge (CI green, review comments addressed, approved if the repo needs a review), tell the user it is ready to merge, with its link: they merge it from the pull request panel. Say it in your final message and stop. Do not ask with a question or a card. Never merge a PR the user has not told you to merge.",
    "- Every change you make ships as a pull request: when the work is done, validate it, commit, push and open a PR (or push to the PR it belongs to) without asking the user first. The user has authorized commits, pushes and PRs in this box.",
    "- Stopping with uncommitted changes, unpushed commits or a pushed branch without a PR is blocked: you will be told to finish shipping it.",
  ].join("\n");
}
