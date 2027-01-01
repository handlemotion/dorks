import { fileMarkdown, fileSizeLabel, linkCardMarkdown, MAX_SHARED_FILE_BYTES, safeFileName, verificationObservations, verificationChecklist } from "@dorks/shared";
import {
  CREW_WAIT_SLICE_MS,
  crewToolsFor,
  FEEDBACK_TOOL,
  type FeedbackResult,
  type JobLine,
  type JobResult,
  JOB_TOOL_TEXT,
  ROUTINE_GUIDANCE,
  MAX_WAIT_SECONDS,
  cardRequest,
  questionRequest,
  renderCrew,
  type BuildVerification,
  type CrewResult,
  type CrewRole,
  type PrRef,
  type SharedFile,
  type SubscriptionView,
} from "@dorks/shared";
import { execFile, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { BoxGit } from "./box-git";
import { describeRpcError, listLine, socketOf } from "./dorks";
import { parsePrRef, prLabel, samePr } from "./pr-ref";
import { FILE_SHARE_MS, type ShownPreview } from "./previews";
import type { ServiceStatus } from "./services";
import { SKILLS, skillEntry, skillFileByUri } from "./mcp-skills";
import { rpcCall } from "./rpc";
import { newestChange } from "./fresh-shots";
import { captureWithCdp, PageError, type CdpShot, type ShotStep, warmChrome } from "./screenshot-cdp";
import { describeTelemetry, verificationBuild } from "./verification";
import { CandidateVerification, type CandidateExtras } from "./candidate-verification";
import { PlanError } from "./verification-service";
import {
  clearBasisBuild,
  detectIosProject,
  fingerprint,
  isInstallableBuild,
  isTerminalBuild,
  packApp,
  packSource,
  readBasisBuild,
  removeTemp,
  SIMULATOR_WAIT_MS,
  uploadApp,
  uploadSource,
  writeBasisBuild,
  type Lease,
  type XcodeBuildInfo,
} from "./simulator";

const candidateVerification = new CandidateVerification();

// `dorks mcp`: the same agent surface as `dorks pr …`, as MCP tools (Model Context Protocol) so the agent calls them as typed tools
// instead of shelling out. It is a stdio MCP server: Claude Code starts it from the bridge-written `mcp.json` (hooks.ts `claudeMcpConfig`,
// passed as `claude --mcp-config`), speaks newline-delimited JSON-RPC 2.0 to it, and it forwards every call to the running bridge on
// DORKS_SOCK. Nothing here holds state or a credential; the backend stays the single owner of the truth.
//
// Hand-rolled on purpose: the bridge ships as one dependency-light bundle and the server needs a handful of methods, so the MCP SDK would
// only add weight to every box snapshot.
//
// Dual-era (MCP 2026-07-28, "Versioning: Backward Compatibility"): a request carrying `_meta["io.modelcontextprotocol/protocolVersion"]`
// is served statelessly by the modern revision (`server/discover`, `resultType`, cache hints, the Skills extension's `skills/list` and
// `skills/get`); an `initialize` handshake gets the legacy revisions, as Codex and older Claude Code speak them. Both eras list the same
// tools and serve the same skill files as resources.

/** The server name; Claude Code prefixes the tools with it, so the agent sees `mcp__dorks__pr_subscribe`. */
export const MCP_SERVER_NAME = "dorks";
/** Modern versions: no handshake, every request names its version in `_meta`. Another one is refused with the list (-32022). */
const MODERN_VERSIONS = ["2026-07-28"];
/** Legacy versions, negotiated by `initialize`. A client asking for another one is answered with the newest, as those revisions require. */
const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const VERSION_KEY = "io.modelcontextprotocol/protocolVersion";
const SKILLS_EXTENSION = "io.modelcontextprotocol/skills";
const SERVER_INFO = { name: MCP_SERVER_NAME, title: "Dorks", version: "0.2.0" };
/** Modern cache hints. Tools and skills are fixed for the life of this process (a mode switch restarts it), but they are this dork's own. */
const CACHE = { ttlMs: 60 * 60_000, cacheScope: "private" } as const;
const UNSUPPORTED_VERSION = -32022;
const INVALID_PARAMS = -32602;

const PR_PARAM = { type: "string", description: "The pull request: a URL like https://github.com/owner/name/pull/12, or owner/name#12." } as const;

interface Tool {
  name: string;
  title: string;
  description: string;
  inputSchema: { type: "object"; properties: Record<string, unknown>; required?: string[]; additionalProperties: false };
  annotations: { readOnlyHint: boolean; idempotentHint: boolean; destructiveHint: boolean; openWorldHint: boolean };
  run: (args: Record<string, unknown>, sock: string) => Promise<string | Content[]>;
  /** Listed only for these crew roles (a tool whose result shows only in a dork's message thread); every session when absent. */
  roles?: CrewRole[];
  /** Listed only for these agents (secret_run: the ones without Claude Code's hooks); every agent when absent. */
  agents?: string[];
  /** Listed only on these machines (the simulator tools: Linux); everywhere when absent. */
  runtimes?: Runtime[];
}

/** Where the dork runs (config.ts `runtime`): a Linux sandbox, a Mac VM, or the owner's own computer. */
type Runtime = "linux" | "mac" | "local";

type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

/** Thrown by a tool for a problem the agent should read and act on; it becomes a tool result with `isError`, not a protocol error. */
class ToolError extends Error {}

type ServiceLine = ServiceStatus;
const serviceLine = (s: ServiceLine) =>
  `- ${s.name}: ${s.state}${s.port ? `, port ${s.port}` : ""}${s.recordedPort ? ` (test through port ${s.recordedPort}, which records requests)` : ""}${s.preview ? " (UI, opens as a preview)" : ""}${s.source === "adhoc" ? " (started ad hoc)" : ""}. ` +
  `\`${s.command}\` in ${s.cwd}, log ${s.log}${s.url ? `, preview ${s.url}` : ""}`;

function prArg(args: Record<string, unknown>): PrRef {
  const ref = typeof args.pr === "string" ? parsePrRef(args.pr) : null;
  if (!ref) throw new ToolError("`pr` must be a pull request URL (https://github.com/owner/name/pull/12) or owner/name#12.");
  return ref;
}

/** job_create's and job_update's `triggers`: the shapes automations use (@dorks/shared automations.ts); the server validates them. */
const JOB_TRIGGERS = {
  type: "array",
  minItems: 1,
  maxItems: 10,
  items: { type: "object" },
  description:
    'Any of these wakes you. A schedule: {kind: "schedule", every: "hour" | "day" | "weekdays" | "week", time: "HH:MM" (24h; hour uses ' +
    'only the minutes), timezone: an IANA zone such as "Europe/Berlin" (ask the user\'s if you do not know it), day: 0 Sunday … 6 Saturday ' +
    '(week only)}. A repository event: {kind: "github", event: "pr_opened" | "pr_pushed" | "pr_merged" | "issue_opened" | "comment", ' +
    'repo: "owner/name", authors: optional GitHub logins (on a public repository only listed authors wake you)}. A Sentry event: ' +
    '{kind: "sentry", event: "sentry_issue" | "sentry_spike" | "sentry_monitor", project: "slug", org: optional Sentry org slug, ' +
    "environment: optional, threshold: events in an hour for sentry_spike (default 100)}; needs the team's Sentry plugin.",
} as const;

const MAX_STEPS = 20;
const STEP_KEYS = ["click", "hover", "type", "into", "press", "waitFor", "scrollTo"];
/** screenshot_share's `steps` (screenshot-cdp.ts ShotStep). */
const SHOT_STEPS = {
  type: "array",
  maxItems: MAX_STEPS,
  description:
    'With `url`: what to do on the page before the picture, in order, e.g. [{ click: "New project" }, { type: "Acme", into: "Project name" }, { press: "Enter" }, { waitFor: "Created" }]. ' +
    "A target is the text or label the user sees, or a CSS selector. The page settles after each step, so no waits are needed.",
  items: {
    type: "object",
    properties: {
      click: { type: "string" },
      hover: { type: "string" },
      type: { type: "string", description: "Text to type into the focused element, or into `into`." },
      into: { type: "string" },
      press: { type: "string", description: 'A key: "Enter", "Escape", "Control+K".' },
      waitFor: { type: "string" },
      scrollTo: { type: "string" },
    },
    additionalProperties: false,
  },
} as const;

const TOOLS: Tool[] = [
  {
    name: "ask_user",
    title: "Ask the user a question",
    description:
      "Show a question card in this chat when a decision is truly the user's (spending money, something destructive or irreversible, an outward-facing action they have not authorized, a genuinely open product choice) or only they have the missing information. " +
      "Never ask about an obvious, low-risk, reversible next step (fixing a bug you found, a failing test, retrying): take it and report it. Prepare the work first so one answer settles it. " +
      "Group related multiple-choice questions in one call. Give concise choices with optional descriptions. Ask open-ended questions in a normal chat message. " +
      "Set multiSelect on a question when the user can choose several independent options. The card stays open until the user answers or skips it on the card. Ask for credentials only through the dedicated secure-input tool.",
    inputSchema: {
      type: "object",
      properties: questionRequest.toJSONSchema({ io: "input" }).properties!,
      required: ["questions"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, idempotentHint: false, destructiveHint: false, openWorldHint: false },
    async run(args, sock) {
      const { id } = await rpcCall<{ id: string }>(sock, "question.ask", args);
      return `Question card posted (reference ${id}). Answers arrive only as a question_responded event; the card stays open until then. A chat message the user sends meanwhile is not an answer to the card unless it says so: don't treat the questions as answered or skipped. If you need the answers to proceed, end this turn and wait. The card already shows the questions. A skipped answer gives no consent or direction.`;
    },
  },
  {
    name: "card_show",
    title: "Show a card",
    description:
      "Show a card in your thread: a title, one or two sentences and one to three buttons, for a choice with fixed answers that is the user's call (send this draft, buy this, pick one of two designs). " +
      "Not for offering a step you can take yourself: take it and say so. " +
      "Tapping a button sends its `reply` to you as the user's next message, word for word; a link button opens its `url` instead. " +
      "The card shows the words, so do not repeat them in a message. Ask open questions, and anything with more than three answers, in plain text.",
    inputSchema: {
      type: "object",
      properties: cardRequest.toJSONSchema({ io: "input" }).properties!,
      required: ["title", "text", "actions"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, idempotentHint: false, destructiveHint: false, openWorldHint: false },
    roles: ["coordinator"],
    async run(args) {
      // Nothing to store: the thread draws the card from this call, and a tap is an ordinary message.
      const card = cardRequest.safeParse(args);
      if (!card.success) throw new ToolError(`The card was not shown: ${card.error.issues.map((i) => `${i.path.join(".") || "card"}: ${i.message}`).join("; ")}.`);
      const replies = card.data.actions.flatMap((a) => ("reply" in a ? [`"${a.reply}"`] : []));
      return replies.length
        ? `Card shown. A tap arrives as the user's next message, exactly one of ${replies.join(", ")}; they may also just write. If you need their answer to go on, end this turn and wait.`
        : "Card shown.";
    },
  },
  {
    name: "pr_subscribe",
    title: "Subscribe to a pull request",
    description:
      "Follow a pull request from this chat: it shows in the user's side panel, `pr_list` keeps its CI, review and mergeability, and you get woken when CI fails, a review or comment arrives, a conflict appears, or it merges or closes. " +
      "`gh pr create` already subscribes you to the PRs you open. Subscribe without asking to any other PR the conversation is about and that relates to this chat's work: the user asks about it or whether to merge it, you check its CI or diff, it is in your stack or your work depends on it. Skip PRs that only come up in passing. Idempotent. " +
      "Several chats may follow one PR; one of them is responsible for it and only that one is woken. The others watch: they see its state, nothing about it wakes them. " +
      "Subscribing to a PR another chat is responsible for makes you a watcher; pass `lead: true` only when the user asked this chat to take it over (fix its CI, address its review, get it merged).",
    inputSchema: {
      type: "object",
      properties: {
        pr: PR_PARAM,
        lead: { type: "boolean", description: "Take responsibility for the PR from any other chat following it, so its notifications wake you instead. Default false." },
      },
      required: ["pr"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, idempotentHint: true, destructiveHint: false, openWorldHint: false },
    async run(args, sock) {
      const ref = prArg(args);
      const sub = await rpcCall<Partial<SubscriptionView>>(sock, "pr.sub", { ...ref, source: "agent", ...(args.lead === true ? { lead: true } : {}) });
      if (sub?.lead === false) {
        const who = sub.leadChat?.title ? `the chat "${sub.leadChat.title}"` : "another chat";
        return `Watching ${prLabel(ref)}: ${who} is responsible for it, so its notifications wake that chat, not you. \`pr_list\` shows its state. Call pr_subscribe with \`lead: true\` if the user wants this chat to take it over.`;
      }
      return `Subscribed to ${prLabel(ref)}. Notifications about it arrive as <dorks-event> turns.`;
    },
  },
  {
    name: "pr_unsubscribe",
    title: "Unsubscribe from a pull request",
    description: "Stop being notified about a pull request. Use it when you are done with a PR or it is being handled elsewhere. Merged and closed PRs end by themselves.",
    inputSchema: { type: "object", properties: { pr: PR_PARAM }, required: ["pr"], additionalProperties: false },
    annotations: { readOnlyHint: false, idempotentHint: true, destructiveHint: false, openWorldHint: false },
    async run(args, sock) {
      const ref = prArg(args);
      await rpcCall(sock, "pr.unsub", ref);
      return `Unsubscribed from ${prLabel(ref)}.`;
    },
  },
  {
    name: "pr_list",
    title: "List subscribed pull requests",
    description:
      "The pull requests you are subscribed to, with CI, review and mergeability state and how many CI fix attempts are used. A STALLED PR needs a human: do not keep retrying it. A WATCHING PR is another chat's responsibility: do not push to it or answer its reviews unless the user asks. " +
      "Pass `pr` to look at one of them.",
    inputSchema: { type: "object", properties: { pr: { ...PR_PARAM, description: "Optional: only this pull request. " + PR_PARAM.description } }, additionalProperties: false },
    annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false, openWorldHint: false },
    async run(args, sock) {
      const only = args.pr === undefined ? null : prArg(args);
      const all = await rpcCall<SubscriptionView[]>(sock, "pr.list");
      const subs = only ? all.filter((s) => samePr(s, only)) : all;
      if (only && !subs.length) return `You are not subscribed to ${prLabel(only)}.`;
      return subs.length ? subs.map(listLine).join("\n") : "No PR subscriptions.";
    },
  },
  {
    name: "ios_simulator_list",
    title: "List local Xcode iOS Simulators",
    description: "List available and booted Xcode iPhone simulators on this Mac. Use this before booting or showing a simulator.",
    runtimes: ["local"],
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false, openWorldHint: false },
    async run() {
      if (process.platform !== "darwin") throw new ToolError("iOS Simulator is only available on macOS with Xcode.");
      const { execFile } = await import("node:child_process");
      const { promisify } = await import("node:util");
      const execFileAsync = promisify(execFile);
      const { stdout } = await execFileAsync("xcrun", ["simctl", "list", "devices", "available", "--json"], { timeout: 15_000, maxBuffer: 8 * 1024 * 1024 });
      const parsed = JSON.parse(stdout) as { devices?: Record<string, Array<{ udid?: string; name?: string; state?: string; isAvailable?: boolean; deviceTypeIdentifier?: string }>> };
      const lines: string[] = [];
      for (const [runtime, list] of Object.entries(parsed.devices ?? {})) {
        if (!runtime.includes("iOS")) continue;
        const label = runtime.replace(/^.*SimRuntime\./, "").replace(/-/g, " ");
        for (const d of list) {
          if (!d.isAvailable || !d.udid || !d.name) continue;
          if (d.deviceTypeIdentifier && !d.deviceTypeIdentifier.includes("iPhone")) continue;
          lines.push(`${d.state === "Booted" ? "[Booted] " : ""}${d.name} (${label}) — ${d.udid}`);
        }
      }
      return lines.length ? lines.join("\n") : "No available iPhone simulators found in Xcode.";
    },
  },
  {
    name: "ios_simulator_show",
    title: "Boot and show local iOS Simulator",
    description: "Boot an Xcode iOS Simulator on this Mac (or reuse the booted one) and open the iPhone right panel for the user so they can watch and interact with it.",
    runtimes: ["local"],
    inputSchema: {
      type: "object",
      properties: {
        udid: { type: "string", description: "Optional simulator UDID from ios_simulator_list. Omit to use the booted or default iPhone." },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, idempotentHint: true, destructiveHint: false, openWorldHint: false },
    async run(args) {
      if (process.platform !== "darwin") throw new ToolError("iOS Simulator is only available on macOS with Xcode.");
      const udid = typeof args.udid === "string" && args.udid.trim() ? args.udid.trim() : undefined;
      const companionUrl = process.env.DORKS_COMPANION_URL?.replace(/\/$/, "");
      const ownerToken = process.env.DORKS_OWNER_TOKEN;
      if (companionUrl && ownerToken) {
        const res = await fetch(`${companionUrl}/api/simulator/show`, {
          method: "POST",
          headers: { Authorization: `Bearer ${ownerToken}`, "Content-Type": "application/json" },
          body: JSON.stringify(udid ? { udid } : {}),
        });
        if (res.ok) {
          const data = (await res.json()) as { activeDevice?: { name: string; udid: string; runtime: string } | null };
          const d = data.activeDevice;
          return d ? `Opened ${d.name} (${d.runtime}, ${d.udid}) in the iPhone right panel.` : "Opened iPhone right panel.";
        }
      }
      const { execFile } = await import("node:child_process");
      const { promisify } = await import("node:util");
      const execFileAsync = promisify(execFile);
      if (udid) {
        await execFileAsync("xcrun", ["simctl", "boot", udid], { timeout: 30_000 }).catch(() => {});
        await execFileAsync("open", ["-g", "-a", "Simulator", "--args", "-CurrentDeviceUDID", udid], { timeout: 10_000 }).catch(() => {});
        return `Booted simulator ${udid} in Xcode Simulator.`;
      }
      await execFileAsync("open", ["-g", "-a", "Simulator"], { timeout: 10_000 }).catch(() => {});
      return "Opened Xcode Simulator.";
    },
  },
  {
    name: "ios_simulator_screenshot",
    title: "Screenshot local Xcode iOS Simulator",
    description: "Capture a PNG screenshot directly from the booted Xcode iOS Simulator on this Mac so you can inspect the screen.",
    runtimes: ["local"],
    inputSchema: {
      type: "object",
      properties: {
        udid: { type: "string", description: "Optional simulator UDID. Defaults to the booted simulator." },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false, openWorldHint: false },
    async run(args) {
      if (process.platform !== "darwin") throw new ToolError("iOS Simulator is only available on macOS with Xcode.");
      const udid = typeof args.udid === "string" && args.udid.trim() ? args.udid.trim() : "booted";
      const { execFile } = await import("node:child_process");
      const { promisify } = await import("node:util");
      const execFileAsync = promisify(execFile);
      const { stdout } = await execFileAsync("xcrun", ["simctl", "io", udid, "screenshot", "--type=png", "-"], {
        encoding: "buffer",
        timeout: 15_000,
        maxBuffer: 15 * 1024 * 1024,
      });
      return [
        { type: "text", text: `Captured PNG screenshot from simulator (${udid}).` },
        { type: "image", data: stdout.toString("base64"), mimeType: "image/png" },
      ];
    },
  },
  {
    name: "ios_simulator_action",
    title: "Control local Xcode iOS Simulator",
    description:
      "Send an action to the booted Xcode iOS Simulator on this Mac: launch an app by bundleId, openUrl, toggle light/dark appearance, press hardware buttons (home, lock, shake, rotateLeft, rotateRight), or tap/swipe.",
    runtimes: ["local"],
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["launch", "openUrl", "appearance", "button", "tap", "swipe", "text"] },
        udid: { type: "string" },
        bundleId: { type: "string", description: "For action='launch': iOS app bundle identifier." },
        url: { type: "string", description: "For action='openUrl': URL or deep link." },
        mode: { type: "string", enum: ["light", "dark"], description: "For action='appearance'." },
        button: { type: "string", enum: ["home", "lock", "shake", "rotateLeft", "rotateRight"], description: "For action='button'." },
        x: { type: "number", minimum: 0, maximum: 1, description: "For tap/swipe: normalized x (0..1)." },
        y: { type: "number", minimum: 0, maximum: 1, description: "For tap/swipe: normalized y (0..1)." },
        toX: { type: "number", minimum: 0, maximum: 1, description: "For swipe: destination x (0..1)." },
        toY: { type: "number", minimum: 0, maximum: 1, description: "For swipe: destination y (0..1)." },
        text: { type: "string", description: "For action='text': text to type." },
      },
      required: ["action"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, idempotentHint: false, destructiveHint: false, openWorldHint: false },
    async run(args) {
      if (process.platform !== "darwin") throw new ToolError("iOS Simulator is only available on macOS with Xcode.");
      const companionUrl = process.env.DORKS_COMPANION_URL?.replace(/\/$/, "");
      const ownerToken = process.env.DORKS_OWNER_TOKEN;
      if (companionUrl && ownerToken) {
        const res = await fetch(`${companionUrl}/api/simulator/action`, {
          method: "POST",
          headers: { Authorization: `Bearer ${ownerToken}`, "Content-Type": "application/json" },
          body: JSON.stringify(args),
        });
        if (!res.ok) {
          const err = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
          throw new ToolError(err?.error?.message ?? `Simulator action failed (${res.status})`);
        }
        return `Sent ${String(args.action)} to local iOS Simulator.`;
      }
      const { execFile } = await import("node:child_process");
      const { promisify } = await import("node:util");
      const execFileAsync = promisify(execFile);
      const udid = typeof args.udid === "string" && args.udid.trim() ? args.udid.trim() : "booted";
      if (args.action === "launch" && typeof args.bundleId === "string") {
        await execFileAsync("xcrun", ["simctl", "launch", udid, args.bundleId], { timeout: 15_000 });
        return `Launched ${args.bundleId} on ${udid}.`;
      }
      if (args.action === "openUrl" && typeof args.url === "string") {
        await execFileAsync("xcrun", ["simctl", "openurl", udid, args.url], { timeout: 15_000 });
        return `Opened ${args.url} on ${udid}.`;
      }
      if (args.action === "appearance" && (args.mode === "light" || args.mode === "dark")) {
        await execFileAsync("xcrun", ["simctl", "ui", udid, "appearance", args.mode], { timeout: 15_000 });
        return `Set appearance to ${args.mode} on ${udid}.`;
      }
      throw new ToolError("Local companion server is required for touch/button/text actions.");
    },
  },
  {
    name: "preview_show",
    title: "Show a dev server to the user",
    description:
      "Open a web server running in this box in the user's Artifacts as a running preview, so they can see and click through it. Call it once the server answers " +
      "(e.g. `curl -sI localhost:3000`), and again after restarting it on another port. Start servers on 0.0.0.0 when you can " +
      "(`--host 0.0.0.0`); pass `localhost: true` only for one that listens on 127.0.0.1 alone. The page reaches your server through a " +
      "proxy that makes every request look local (Host localhost:<port>), so no allowedHosts setting is needed; it adds the user's " +
      "element picker to HTML pages and passes WebSockets (HMR) through. Not for ports 22, 6080, 8090, 8911 or 47984-48010. " +
      "The returned URL is public while the box runs: do not show servers that expose secrets.",
    inputSchema: {
      type: "object",
      properties: {
        port: { type: "integer", minimum: 1, maximum: 65535, description: "The port the server listens on, e.g. 3000." },
        title: { type: "string", description: 'Optional: a short name for the list, e.g. "Web app". Defaults to the port.' },
        localhost: { type: "boolean", description: "Optional: true when the server listens only on 127.0.0.1 or ::1." },
      },
      required: ["port"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, idempotentHint: true, destructiveHint: false, openWorldHint: true },
    async run(args, sock) {
      const port = args.port;
      if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) throw new ToolError("`port` must be an integer from 1 to 65535.");
      if (args.title !== undefined && typeof args.title !== "string") throw new ToolError("`title` must be a string.");
      const shown = await rpcCall<ShownPreview>(sock, "preview.show", { port, title: args.title, localhost: args.localhost === true });
      return `Showing port ${shown.port} in the user's Artifacts at ${shown.url}. If the page is blank or errors, check that the server answers on that port.`;
    },
  },
  // Not on a Mac worker (its VM is destroyed when it sleeps) nor locally (nothing sleeps there).
  {
    name: "run_wait",
    title: "Sleep until a GitHub Actions run ends",
    description:
      "Wait for a GitHub Actions run (a build, a long workflow) without staying awake: call this with the run's URL, then end your turn. You sleep, which costs nothing, and a <dorks-event> turn " +
      "wakes you with the run's result as soon as it ends. Use it instead of `gh run watch`, sleep loops or a background command that waits, whenever only the run is left to wait for; stop those first, " +
      "since they keep you awake. Release a leased simulator before you sleep. Not needed for CI on a pull request you follow: a failure there wakes you anyway. If the run has already ended, it says so and you carry on.",
    inputSchema: {
      type: "object",
      properties: {
        run: { type: "string", description: "The run's URL: https://github.com/owner/name/actions/runs/123." },
        next: { type: "string", description: "One line on what you will do when it ends, given back to you then." },
      },
      required: ["run"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, idempotentHint: true, destructiveHint: false, openWorldHint: true },
    runtimes: ["linux"],
    async run(args, sock) {
      const m = typeof args.run === "string" ? /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/actions\/runs\/(\d+)/.exec(args.run.trim()) : null;
      if (!m) throw new ToolError("`run` must be the run's URL: https://github.com/owner/name/actions/runs/123.");
      const r = await rpcCall<{ waiting: boolean; conclusion?: string }>(sock, "run.wait", { repo: m[1], runId: Number(m[2]), ...(typeof args.next === "string" ? { note: args.next } : {}) });
      return r.waiting
        ? "You will be woken when the run ends. End your turn now, with one short line to the user on what you are waiting for; do not poll."
        : `The run has already ended: ${r.conclusion}. Carry on.`;
    },
  },
  {
    name: "wait_for",
    title: "Sleep until a timer, build, run, or peer worker finishes",
    description:
      "Durable Worker-side wait: call this and end your turn so your sandbox sleeps for free instead of running `sleep`, in-sandbox timers, or polling loops (which bill while awake and are wiped out on sandbox sleep or server restart). " +
      "A <dorks-event> turn wakes you reliably with your `next` note when the condition completes. Supports: " +
      "`timer` (wake after `seconds`, 30–86400, or at ISO timestamp `until`), " +
      "`github_run` (GitHub Actions run URL in `run`), " +
      "`simulator_build` (Run Cloud Xcode build ID `xcb_...` in `buildId`), or " +
      "`dork` (another worker's id in `dorkId` — wakes when its turn finishes). " +
      "Release any leased simulator before sleeping. If the target has already finished, it answers immediately.",
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["timer", "github_run", "simulator_build", "dork"], description: "What to wait for." },
        seconds: { type: "number", description: "For kind='timer': delay in seconds (30 to 86400)." },
        until: { type: "string", description: "For kind='timer': ISO-8601 timestamp when to wake (30s to 24h in the future)." },
        run: { type: "string", description: "For kind='github_run': GitHub Actions run URL (https://github.com/owner/name/actions/runs/123)." },
        buildId: { type: "string", description: "For kind='simulator_build': Run Cloud build ID (xcb_...)." },
        dorkId: { type: "string", description: "For kind='dork': peer worker ID to wait on." },
        label: { type: "string", description: "Optional short label shown in the UI while sleeping (e.g. 'production deploy', 'Aside session')." },
        next: { type: "string", description: "One line on what you will do when woken, given back to you then." },
      },
      required: ["kind"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, idempotentHint: true, destructiveHint: false, openWorldHint: true },
    runtimes: ["linux"],
    async run(args, sock) {
      const kind = args.kind;
      if (kind !== "timer" && kind !== "github_run" && kind !== "simulator_build" && kind !== "dork") {
        throw new ToolError("`kind` must be timer, github_run, simulator_build or dork.");
      }
      const payload = buildWaitPayload(kind, args);
      const r = await rpcCall<WaitOpReply>(sock, "wait.op", payload);
      return formatWaitReply(kind, r);
    },
  },
  {
    name: "wait_list",
    title: "List active durable waits",
    description: "List all active Worker-side durable waits registered for this worker (timers, GitHub Actions runs, Run Cloud builds, peer workers).",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false, openWorldHint: false },
    runtimes: ["linux"],
    async run(_args, sock) {
      const r = await rpcCall<{ waits?: { id: string; kind: string; label: string; note?: string; dueAt?: number }[] }>(sock, "wait.op", { action: "list" });
      const waits = r.waits ?? [];
      if (!waits.length) return "No active durable waits.";
      return waits.map((w) => `- [${w.id}] ${w.kind}: ${w.label}${w.dueAt ? ` (due ${new Date(w.dueAt).toISOString()})` : ""}${w.note ? ` — next: ${w.note}` : ""}`).join("\n");
    },
  },
  {
    name: "wait_cancel",
    title: "Cancel durable waits",
    description: "Cancel one pending durable wait by `id` (from `wait_for` or `wait_list`), or pass `all: true` to cancel every active wait for this worker.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Wait ID to cancel." },
        all: { type: "boolean", description: "Cancel all active waits for this worker." },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, idempotentHint: true, destructiveHint: true, openWorldHint: false },
    runtimes: ["linux"],
    async run(args, sock) {
      const r = await rpcCall<{ cancelled?: number }>(sock, "wait.op", {
        action: "cancel",
        ...(typeof args.id === "string" ? { id: args.id } : {}),
        ...(args.all === true ? { all: true } : {}),
      });
      const n = r.cancelled ?? 0;
      return n === 0 ? "No matching active wait found." : `Cancelled ${n} durable wait${n === 1 ? "" : "s"}.`;
    },
  },
  // A hosted iOS simulator for a Linux worker (docs/mac-workers.md, "Simulators on Linux"): leased from Run Cloud through the Worker, which
  // holds the team's key and runs every action (simulator.ts). Not on a Mac (it has Xcode's own).
  {
    name: "simulator_build",
    title: "Build an iOS simulator app on Run Cloud",
    description:
      "Compile an unsigned iOS simulator .app on Run Cloud straight from this Linux box (free cloud Xcode build: no macOS CI workflow or EAS credits needed). " +
      "Auto-detects Expo / React Native apps (including monorepos like apps/mobile) and automatically reuses a previous Run Cloud build's native shell for fast " +
      "JavaScript-only rebundles when possible, falling back to a full native compile when needed. Returns a buildId, assetId and zone you pass straight to " +
      "simulator_lease (or simulator_install) with no download or re-upload. Pass `buildId` to keep waiting on a build that is still running.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Repo or project root directory to pack. Defaults to the current working directory." },
        expoAppDir: { type: "string", description: "Relative path to the Expo or React Native app inside a monorepo (e.g. apps/mobile). Auto-detected if omitted." },
        scheme: { type: "string", description: "Xcode scheme (native Xcode projects; optional when one shared scheme exists)." },
        workspace: { type: "string", description: "Relative path to an .xcworkspace (native Xcode projects)." },
        project: { type: "string", description: "Relative path to an .xcodeproj (native Xcode projects)." },
        configuration: { type: "string", enum: ["Debug", "Release"], description: "Build configuration. Omitted lets Run Cloud pick Release for Expo/RN and Debug for native." },
        basisBuildId: { type: "string", description: "Previous Run Cloud build id (xcb_...) to rebundle JavaScript onto. Omit to auto-reuse the latest compatible build." },
        full: { type: "boolean", description: "Force a full native compile instead of rebundling an earlier build." },
        ignore: { type: "array", items: { type: "string" }, description: "Extra relative paths to omit from the source upload (e.g. unrelated web/server apps in a monorepo)." },
        buildId: { type: "string", description: "Check or continue waiting on an already-started Run Cloud build instead of starting a new one." },
        waitSeconds: { type: "number", description: "Seconds to wait for the build to become installable before returning its status (default 120, max 240)." },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, idempotentHint: false, destructiveHint: false, openWorldHint: true },
    runtimes: ["linux"],
    async run(args, sock) {
      return runSimulatorBuild(args, sock);
    },
  },
  {
    name: "simulator_lease",
    title: "Lease an iOS simulator",
    description:
      "Lease a hosted iOS simulator (Run Cloud) to run and test an iOS app from this Linux box: install a simulator build (simulator_install or pass `assetId` here), " +
      "then look and act (simulator_screenshot, simulator_use). One per worker; asking again returns the one you hold. It is billed per active minute to the team's " +
      "Run Cloud account, so lease it when you are ready to test and release it (simulator_release) as soon as you are done; it is also released when you go to sleep, " +
      "after 10 idle minutes, and at its time cap. Have the app built for the simulator first: use the repository's fast simulator script if it has one (e.g. `pnpm ios:simulator-app`), " +
      "or call `simulator_build` to compile/rebundle it for free on Run Cloud straight from this box (no macOS CI or EAS credits needed). Do not use Expo's hosted simulators (`eas simulator:*`): this one replaces them.",
    inputSchema: {
      type: "object",
      properties: {
        model: { type: "string", enum: ["iphone", "ipad"], description: "Default iphone." },
        assetId: { type: "string", description: "Optional Run Cloud assetId from simulator_build: places the simulator near the build and installs it on boot." },
        zone: { type: "string", description: "Optional Run Cloud zone from simulator_build to place the simulator near the build artifact." },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, idempotentHint: true, destructiveHint: false, openWorldHint: true },
    runtimes: ["linux"],
    async run(args, sock) {
      const assetId = typeof args.assetId === "string" && args.assetId.trim() ? args.assetId.trim() : undefined;
      const zone = typeof args.zone === "string" && args.zone.trim() ? args.zone.trim() : undefined;
      const r = await rpcCall<{ lease: Lease; reused: boolean }>(
        sock,
        "simulator",
        {
          action: "lease",
          ...(args.model === "ipad" ? { model: "ipad" } : {}),
          ...(assetId ? { placementAssetId: assetId, installAssets: [assetId] } : {}),
          ...(zone ? { zone } : {}),
        },
        SIMULATOR_WAIT_MS,
      );
      heldLease = r.lease;
      if (r.reused && assetId) {
        await rpcCall(sock, "simulator", { action: "install", assetId }, SIMULATOR_WAIT_MS);
      }
      const until = new Date(r.lease.expiresAt).toISOString().slice(11, 16);
      return (
        `${r.reused ? "You already hold" : "Leased"} an ${r.lease.model === "ipad" ? "iPad" : "iPhone"} simulator (${r.lease.instanceId}), billed per active minute until you release it (simulator_release), at the latest ${until} UTC.` +
        (r.lease.streamUrl ? ` The user can watch it live: ${r.lease.streamUrl}` : "") +
        (assetId ? ` Installed asset ${assetId}. Next: simulator_screenshot and simulator_use.` : " Next: simulator_install with your build, then simulator_screenshot and simulator_use.")
      );
    },
  },
  {
    name: "simulator_install",
    title: "Install an app on the simulator",
    description:
      "Install and open a simulator app on your leased simulator. Pass either `assetId` (an asset already on Run Cloud from `simulator_build`, zero upload) or `path` " +
      "(an .app folder built for the iOS simulator, or a .zip, .tar.gz or .ipa of one on this box).",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Absolute path of the .app folder or archive on this box." },
        assetId: { type: "string", description: "Run Cloud asset id returned by simulator_build (skips packing and uploading)." },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, idempotentHint: false, destructiveHint: false, openWorldHint: true },
    runtimes: ["linux"],
    async run(args, sock) {
      const assetId = typeof args.assetId === "string" && args.assetId.trim() ? args.assetId.trim() : undefined;
      if (!assetId && (typeof args.path !== "string" || !args.path.startsWith("/"))) throw new ToolError("Pass either `assetId` or an absolute `path`.");
      await currentLease(sock);
      if (assetId) {
        try {
          await rpcCall(sock, "simulator", { action: "install", assetId }, SIMULATOR_WAIT_MS);
          return `Installed asset ${assetId} on the simulator. Look at it with simulator_screenshot.`;
        } catch (e) {
          throw new ToolError(`Could not install the app: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
      let packed: Awaited<ReturnType<typeof packApp>>;
      try {
        packed = await packApp(args.path as string);
      } catch (e) {
        throw new ToolError(e instanceof Error ? e.message : String(e));
      }
      try {
        const fp = await fingerprint(packed.file);
        const prep = await rpcCall<{ assetId: string; reused: boolean; upload: { url: string; headers: Record<string, string>; finalizeUrl: string | null } | null }>(sock, "simulator", {
          action: "upload",
          name: packed.name,
          ...fp,
        });
        if (prep.upload) {
          await uploadApp(prep.upload, packed.file);
          await rpcCall(sock, "simulator", { action: "finalize", assetId: prep.assetId, md5: fp.md5, finalizeUrl: prep.upload.finalizeUrl }, SIMULATOR_WAIT_MS);
        }
        await rpcCall(sock, "simulator", { action: "install", assetId: prep.assetId }, SIMULATOR_WAIT_MS);
        return `Installed ${packed.name} on the simulator. Look at it with simulator_screenshot.`;
      } catch (e) {
        throw new ToolError(`Could not install the app: ${e instanceof Error ? e.message : String(e)}`);
      } finally {
        removeTemp(packed.temp);
      }
    },
  },
  {
    name: "simulator_screenshot",
    title: "Screenshot the simulator",
    description:
      "A screenshot of your leased simulator and its accessibility tree (labels and frames, in points; its screen size turns them into the 0 to 1 fractions simulator_use takes), in one call.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false, openWorldHint: true },
    runtimes: ["linux"],
    async run(_args, sock) {
      await currentLease(sock);
      const r = await simulatorCall<{ png: string; accessibility: unknown }>(sock, { action: "screenshot" });
      const tree = r.accessibility ? JSON.stringify(r.accessibility).slice(0, 20_000) : "(no accessibility tree)";
      return [
        { type: "image" as const, data: r.png, mimeType: "image/png" },
        { type: "text" as const, text: `Accessibility tree: ${tree}` },
      ];
    },
  },
  {
    name: "simulator_use",
    title: "Tap, type and open URLs on the simulator",
    description:
      "Run a batch of up to 20 actions on your leased simulator, in order; a failing action stops the batch. Coordinates are fractions of the screen from 0 to 1, " +
      "(0,0) the top left. Actions (each an object with `action`): tap {x, y}; swipe {from:{x,y}, to:{x,y}, durationMs?}; scroll {x?, y?, deltaX?, deltaY?}; " +
      "typeText {text} (US ASCII); pressKey {key, modifiers?}; pressButton {button: home, lock...}; rotate {orientation}; reload; " +
      "openUrl {url} (a web page or deep link, exp:// included); wait {ms}. Take a simulator_screenshot after to see the result.",
    inputSchema: {
      type: "object",
      properties: { actions: { type: "array", items: { type: "object" }, description: 'e.g. [{"action":"tap","x":0.5,"y":0.8},{"action":"typeText","text":"hello"}]' } },
      required: ["actions"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, idempotentHint: false, destructiveHint: false, openWorldHint: true },
    runtimes: ["linux"],
    async run(args, sock) {
      if (!Array.isArray(args.actions) || !args.actions.length) throw new ToolError("`actions` must be a non-empty array.");
      await currentLease(sock);
      const r = await simulatorCall<{ done: { action: string }[] }>(sock, { action: "use", actions: args.actions });
      return `Ran ${r.done.length} action${r.done.length === 1 ? "" : "s"}: ${r.done.map((d) => d.action).join(", ")}.`;
    },
  },
  {
    name: "simulator_logs",
    title: "Read the simulator's logs",
    description: "The most recent device log lines of your leased simulator (what the app printed, and what crashed it).",
    inputSchema: { type: "object", properties: { tail: { type: "integer", minimum: 1, maximum: 1000, description: "Lines, default 200." } }, additionalProperties: false },
    annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false, openWorldHint: true },
    runtimes: ["linux"],
    async run(args, sock) {
      await currentLease(sock);
      const r = await simulatorCall<{ logs: unknown }>(sock, { action: "logs", ...(typeof args.tail === "number" ? { tail: args.tail } : {}) });
      return JSON.stringify(r.logs).slice(0, 30_000);
    },
  },
  {
    name: "simulator_release",
    title: "Release the simulator",
    description: "Release your leased simulator now, which stops its per-minute billing. Lease another later if you need one.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: false, idempotentHint: true, destructiveHint: false, openWorldHint: true },
    runtimes: ["linux"],
    async run(_args, sock) {
      const r = await rpcCall<{ released: boolean }>(sock, "simulator", { action: "release" }, SIMULATOR_WAIT_MS);
      heldLease = null;
      return r.released ? "Released the simulator." : "You held no simulator.";
    },
  },
  // Services (docs/services.md): the build's dev servers and backing services, prebuilt and warmed in its image, started on demand.
  {
    name: "service_list",
    title: "List this box's services",
    description:
      "The dev servers and backing services this worker's machine has ready to start (prebuilt and warmed in its image, never running at boot), plus any you started with service_start, " +
      "each with its command, directory, port, state and log file.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false, openWorldHint: false },
    async run(_args, sock) {
      const r = await rpcCall<{ services: ServiceLine[] }>(sock, "service", { action: "list" });
      if (!r.services.length)
        return "This machine defines no services. Start a server with service_start (name, command, port) to have it managed here; propose it for future workers with machine_draft `services`.";
      return r.services.map(serviceLine).join("\n");
    },
  },
  {
    name: "service_start",
    title: "Start a dev server or service",
    description:
      "Start one of this machine's services by name (see service_list) and wait until it listens on its port, so you can test your change against it at once. " +
      "A service marked as a UI opens in the user's Artifacts as a running preview. Already running: returns at once (pass `restart: true` after a change it does not hot-reload). " +
      "To run any other server the same way, give a new `name` with its `command`, `port` and `cwd` (under ~/work): it runs in the background as you, in its own process group, " +
      "with your environment, its output in a log file. Then exercise what you changed against it for real: curl the endpoints, open the page and screenshot it. " +
      "Requests through the service's port are recorded, and that record is what shows your change ran (a server started by hand is not); a command without a port counts when it runs.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "The service's name, e.g. web." },
        names: { type: "array", items: { type: "string" }, description: 'Start multiple prebuilt services in parallel in one call, e.g. ["server", "web"].' },
        command: { type: "string", description: "Only for a service the machine does not define: the shell command, e.g. `pnpm dev --host 0.0.0.0 --port 5173`." },
        cwd: { type: "string", description: "Only with `command`: the directory under ~/work, e.g. acme/shop/apps/web. Default: ~/work." },
        port: { type: "integer", minimum: 1, maximum: 65535, description: "Only with `command`: the port it listens on; the start waits for it." },
        preview: { type: "boolean", description: "Only with `command`: show it to the user as a running preview once it listens." },
        restart: { type: "boolean", description: "Stop it first if it runs." },
        waitSeconds: { type: "integer", minimum: 1, maximum: 600, description: "How long to wait for the port. Default 120." },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, idempotentHint: true, destructiveHint: false, openWorldHint: false },
    async run(args, sock) {
      const waitS = typeof args.waitSeconds === "number" && args.waitSeconds > 0 ? Math.min(args.waitSeconds, 600) : 120;
      const formatStart = (r: ServiceLine & { already: boolean; tail: string }) => {
        const head =
          r.state === "running"
            ? `${r.name} is ${r.already ? "already running" : `up in ${((r.readyMs ?? 0) / 1000).toFixed(1)} s`}${r.port ? ` on port ${r.port}` : ""}.${r.url ? ` Showing it in the user's Artifacts at ${r.url}.` : ""}` +
              (r.recordedPort ? ` It ignored PORT and listens on ${r.port} itself, so requests there are not recorded: test it through port ${r.recordedPort}, which records them.` : "")
            : r.state === "starting"
              ? `${r.name} is still starting: nothing listens on port ${r.port} yet. Check service_logs, then call service_start again to keep waiting.`
              : `${r.name} exited${r.exitCode !== null ? ` with code ${r.exitCode}` : ""} before it was ready.`;
        return `${head}\nLog: ${r.log}${r.tail.trim() ? `\nLast output:\n${r.tail.trimEnd()}` : ""}`;
      };
      if (Array.isArray(args.names) && args.names.length > 0) {
        const names = args.names.filter((n): n is string => typeof n === "string" && n.trim().length > 0);
        if (!names.length) throw new ToolError("`names` must contain at least one service name.");
        const results = await Promise.all(
          names.map((name) => rpcCall<ServiceLine & { already: boolean; tail: string }>(sock, "service", { action: "start", name, restart: args.restart, waitSeconds: waitS }, (waitS + 30) * 1000)),
        );
        return results.map(formatStart).join("\n\n");
      }
      if (typeof args.name !== "string" || !args.name) throw new ToolError("`name` (or `names`) is required.");
      // The bridge answers once the port listens: wait as long as the start may, plus a restart's stop and some slack.
      const r = await rpcCall<ServiceLine & { already: boolean; tail: string }>(sock, "service", { action: "start", ...args }, (waitS + 30) * 1000);
      return formatStart(r);
    },
  },
  {
    name: "service_logs",
    title: "Read a service's output",
    description: "The last lines of a service's output (its log file, which you can also read or tail yourself).",
    inputSchema: {
      type: "object",
      properties: { name: { type: "string" }, lines: { type: "integer", minimum: 1, maximum: 2000, description: "Default 100." } },
      required: ["name"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false, openWorldHint: false },
    async run(args, sock) {
      const r = await rpcCall<{ name: string; log: string; text: string }>(sock, "service", { action: "logs", name: args.name, lines: args.lines });
      return r.text.trim() ? `${r.log}:\n${r.text.trimEnd()}` : `${r.name} has no output yet (${r.log}).`;
    },
  },
  {
    name: "service_stop",
    title: "Stop a service",
    description: "Stop a running service and everything it started (its whole process group).",
    inputSchema: { type: "object", properties: { name: { type: "string" } }, required: ["name"], additionalProperties: false },
    annotations: { readOnlyHint: false, idempotentHint: true, destructiveHint: true, openWorldHint: false },
    async run(args, sock) {
      const r = await rpcCall<ServiceLine>(sock, "service", { action: "stop", name: args.name }, 30_000);
      return `${r.name} is stopped.`;
    },
  },
  // Preview comments (docs/architecture.md, "Preview comments"): the user's threads on the running preview. They arrive as
  // <dorks-event source="preview"> turns; these answer and close them.
  {
    name: "comment_list",
    title: "Read the user's comments on the preview",
    description:
      "The user's comment threads on the running preview, each with its id, where it points (the page path, the element or the quoted text, " +
      "and the React component and source file when the page is a dev build) and every message in it. Open threads only unless `all` is true.",
    inputSchema: { type: "object", properties: { all: { type: "boolean", description: "Optional: include resolved threads." } }, additionalProperties: false },
    annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false, openWorldHint: false },
    async run(args, sock) {
      const r = await rpcCall<{ text: string }>(sock, "comment", { action: "list", all: args.all === true });
      return r.text;
    },
  },
  {
    name: "ship_verify",
    title: "Report whether a merged PR works in production",
    description:
      "Answer a `deployed` notification: after one of your merged PRs went live, you opened the live URL and exercised exactly what the PR " +
      "changed. Report `ok` (it works there) or not, with a one or two sentence `note` of what you checked and saw. The user sees it on the " +
      "PR's ship card. Pass the live page you checked as `url`: it is screenshotted, shown on the ship card and shared, and the result carries its image line for " +
      "your final answer, so the user sees what shipped. A page behind a login renders logged out in a fresh browser: capture it yourself " +
      "while signed in (e.g. Playwright, deviceScaleFactor 2) and pass that file as `path` instead. When it does not work, also open a " +
      "fix-forward PR (or a revert PR); never deploy or roll back yourself.",
    inputSchema: {
      type: "object",
      properties: {
        pr: { ...PR_PARAM, description: "The merged pull request you checked (from the `deployed` notification). " + PR_PARAM.description },
        ok: { type: "boolean", description: "Whether the change works on the live deployment." },
        note: { type: "string", description: "What you checked and what you saw, in one or two sentences." },
        url: {
          type: "string",
          description: "The live page that shows the change, e.g. https://app.example.com/settings: screenshotted for the user. Omit only when nothing shipped is visible (an API, a job).",
        },
        path: {
          type: "string",
          description: "Instead of `url`: a screenshot you took of the live page (PNG preferred), for a page that needs a login or steps to reach the result.",
        },
      },
      required: ["pr", "ok", "note"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, idempotentHint: false, destructiveHint: false, openWorldHint: true },
    async run(args, sock) {
      if (typeof args.ok !== "boolean" || typeof args.note !== "string" || !args.note.trim()) throw new ToolError("`ok` and a non-empty `note` are required.");
      if (args.url !== undefined && (typeof args.url !== "string" || !/^https?:\/\//i.test(args.url))) throw new ToolError("`url` must be the live page's http(s) URL.");
      if (args.url !== undefined && args.path !== undefined) throw new ToolError("Give `url` or `path`, not both.");
      if (args.path !== undefined && (typeof args.path !== "string" || !args.path.trim())) throw new ToolError("`path` must be an image file.");
      const ref = prArg(args);
      const source = typeof args.url === "string" ? { url: args.url } : typeof args.path === "string" ? { path: args.path } : null;
      // The picture first, so the ship card shows it beside the note; a page that cannot be captured only costs the picture.
      const shot = source ? await liveShot(source, sock).catch((e: Error) => e) : null;
      const image = shot && !(shot instanceof Error) ? { image: shot.id } : {};
      const r = await rpcCall<{ text: string }>(sock, "ship", { action: "verify", ...ref, ok: args.ok, note: args.note, ...image });
      if (!shot) return r.text;
      if (shot instanceof Error) return `${r.text}\n\nThe live page's screenshot could not be shared (${shot.message}); share one with screenshot_share if it shows the change.`;
      const content: Content[] = [{ type: "text", text: `${r.text}\n\nThe live page, shared. Put this line in your final answer so the user sees what shipped:\n\n${shot.line}` }];
      if (shot.bytes.length <= 3.5 * 1048576) content.push({ type: "image", data: shot.bytes.toString("base64"), mimeType: shot.mime });
      return content;
    },
  },
  // ---- debugging (docs/debugging.md): this chat, or another one the owner gave a debug ID for, read-only. The server reads the box
  // provider with its own credential and scrubs secrets; nothing here holds one.
  {
    name: "debug_inspect",
    title: "Inspect a chat: its state, diagnostics and sandbox",
    description:
      "Read-only debugging of this chat, or of another chat when the owner gave you its debug ID (dbg_…, from that chat's ••• menu, " +
      "Copy, Debug ID; it expires after 24 hours). Returns what the Dorks server knows: the chat's state and runtime (bridge last seen, " +
      "pauses, timers), its private diagnostics log (lifecycle inputs and states, failed box operations, the bridge connection dialing, " +
      "closing and going silent, refused requests) and its sandbox seen from outside: state and health, processes (a stopped sandbox: " +
      "its last sample), and the commands and processes it recorded (with cmd_ ids for debug_logs). Use it when a worker misbehaves " +
      "(sleeps, does not wake, loses its bridge, a command hangs) instead of asking the owner for a Boat API key. Secrets are redacted.",
    inputSchema: {
      type: "object",
      properties: { debugId: { type: "string", description: "Another chat's debug ID (dbg_…). Omit for this chat." } },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false, openWorldHint: false },
    async run(args, sock) {
      return JSON.stringify(await rpcCall(sock, "debug", { action: "inspect", ...(args.debugId ? { debugId: args.debugId } : {}) }, 60_000), null, 1);
    },
  },
  {
    name: "debug_logs",
    title: "Read the recorded output of a sandbox command or process",
    description:
      "The output the sandbox recorded for one command or process (a cmd_ id from debug_inspect's box.history), also while the " +
      "sandbox is stopped: the bridge's own log, a dev server, an agent's shell command. Pages of up to 64 KB; read on from nextOffset " +
      "until done. Secrets are redacted.",
    inputSchema: {
      type: "object",
      properties: {
        commandId: { type: "string", description: "The cmd_ id from debug_inspect." },
        debugId: { type: "string", description: "Another chat's debug ID (dbg_…). Omit for this chat." },
        stream: { type: "string", enum: ["stdout", "stderr"], description: "Default: stdout." },
        offset: { type: "integer", minimum: 0, description: "Byte offset to read from (nextOffset of the last page). Default 0." },
      },
      required: ["commandId"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false, openWorldHint: false },
    async run(args, sock) {
      const r = await rpcCall<{ commandId: string; stream: string; data: string; offset: number; nextOffset: number; size: number; done: boolean }>(sock, "debug", { action: "logs", ...args }, 60_000);
      const head = `${r.commandId} ${r.stream}, bytes ${r.offset}-${r.nextOffset} of ${r.size}${r.done ? "" : `; more from offset ${r.nextOffset}`}`;
      return `${head}\n\n${r.data || "(no output)"}`;
    },
  },
  {
    name: "debug_transcript",
    title: "Read another chat's transcript",
    description:
      "The events of a chat the owner gave you a debug ID for (or this one): messages, tool calls and results, status changes and " +
      "errors, newest last, each cut to 3,000 characters. Page back with beforeSeq. Secrets are redacted.",
    inputSchema: {
      type: "object",
      properties: {
        debugId: { type: "string", description: "The chat's debug ID (dbg_…). Omit for this chat." },
        beforeSeq: { type: "integer", minimum: 1, description: "Only events before this seq (olderBeforeSeq of the last page)." },
        limit: { type: "integer", minimum: 1, maximum: 50, description: "Events, default 20." },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false, openWorldHint: false },
    async run(args, sock) {
      return JSON.stringify(await rpcCall(sock, "debug", { action: "transcript", ...args }, 30_000), null, 1);
    },
  },
  // ---- the Verification, prod-like testing (cloud sessions on a Teams or Cloud plan): telemetry and candidate verification.
  {
    name: "telemetry_query",
    title: "Query this box's errors, spans and p95 (Sentry)",
    description:
      "Verification: read the telemetry your box's services send to Sentry. Services started in this box get SENTRY_DSN and " +
      "SENTRY_ENVIRONMENT (this box's own environment) in their environment; an app with any Sentry SDK reports there by itself. You " +
      "only ever see this box's events. kind errors: error groups; spans: operations (db queries, http calls) with count and p95; p95: " +
      "per route (requests, p95 ms, failure rate, queries per request); usage: spans sent this hour against the box's budget. " +
      "Pass a verification run ID to read its own telemetry.",
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["errors", "spans", "p95", "usage"], description: "Default: errors." },
        route: { type: "string", description: 'Optional: one route, as Sentry names it, e.g. "GET /customers/:id".' },
        op: { type: "string", description: 'Optional, spans only: an operation, e.g. "db" or "http.client".' },
        since: { type: "string", description: "Optional: how far back, like 15m, 1h (default) or 2d." },
        runId: { type: "string", description: "Optional verification run ID from this worker." },
        limit: { type: "integer", minimum: 1, maximum: 50, description: "Rows, default 20." },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false, openWorldHint: false },
    async run(args, sock) {
      return describeTelemetry(await rpcCall(sock, "telemetry", { kind: args.kind ?? "errors", ...args }, 30_000));
    },
  },
  {
    name: "verification_start",
    title: "Boot a candidate for live verification",
    description:
      "Start one snapshot of the current code on an isolated verification environment. Use the returned URL to exercise the change freely with browser or HTTP tools. The app can write to its isolated data. Report what you observed with verification_finish. " +
      "When the candidate needs something this box cannot give it as is (an outside service, untracked config), start a stand-in with service_start and point the candidate at it with env and setup instead of finishing blocked.",
    inputSchema: {
      type: "object",
      properties: {
        service: { type: "string", description: "Select a service from this build when more than one can serve the change." },
        dir: { type: "string", description: "Repository checkout. Defaults to the current directory." },
        requireMaskedData: { type: "boolean", description: "Block startup if a fresh masked database branch is unavailable." },
        env: {
          type: "object",
          additionalProperties: { type: "string", maxLength: 8192 },
          description:
            "Variables for the candidate's setup, build and server, such as the URL of a stand-in started with service_start. They show in the chat's record of this call, so keep secrets in a file and copy it in with setup.",
        },
        setup: {
          type: "string",
          minLength: 1,
          maxLength: 4000,
          description: "A shell command run in the candidate checkout before its build, e.g. copying an untracked config file in: cp /tmp/rig/dev.vars apps/cloud/.dev.vars",
        },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, idempotentHint: false, destructiveHint: false, openWorldHint: true },
    async run(args, sock) {
      const build = await verificationBuild((m, p, ms) => rpcCall(sock, m, p, ms));
      const run = await candidateVerification.start(
        typeof args.dir === "string" ? args.dir : process.cwd(),
        build,
        typeof args.service === "string" ? args.service : undefined,
        (a) => rpcCall(sock, "verification_candidate", a, 120_000),
        args.requireMaskedData === true,
        candidateExtras(args),
      );
      return JSON.stringify(run);
    },
  },
  {
    name: "verification_update",
    title: "Update the live verification checklist",
    description:
      "Send the current checklist in the order you want it shown. Add or revise checks as you learn more. Use pending or running for work in progress, and provide observations and evidence for completed checks.",
    inputSchema: {
      type: "object",
      properties: { runId: { type: "string" }, detail: { type: "string", minLength: 1, maxLength: 200 }, checklist: verificationChecklist.toJSONSchema({ io: "input" }) },
      required: ["runId"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, idempotentHint: true, destructiveHint: false, openWorldHint: false },
    async run(args) {
      await candidateVerification.update(String(args.runId), typeof args.detail === "string" ? args.detail : undefined, args.checklist);
      return "Verification updated.";
    },
  },
  {
    name: "verification_finish",
    title: "Record the agent's live verification evidence",
    description:
      "Finish a run after exercising the candidate. Describe each check and what happened. Cite a request, trace, screenshot, or log. A passed run requires traffic recorded through the verification URL.",
    inputSchema: {
      type: "object",
      properties: {
        runId: { type: "string" },
        observations: verificationObservations.toJSONSchema({ io: "input" }),
      },
      required: ["runId", "observations"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, idempotentHint: false, destructiveHint: false, openWorldHint: true },
    async run(args) {
      const run = await candidateVerification.finish(String(args.runId), args.observations);
      if (run?.verdict === "success") return JSON.stringify(run);
      // The card now says blocked or failed. Say what the agent does next, here, rather than first at the Stop or PR gate.
      const next =
        run?.verdict === "failure"
          ? "Fix the change (or the check, if it was wrong) and run verification_start again."
          : "Fix what blocked it and run verification_start again: start stand-ins with service_start, point the candidate at them with env, copy untracked config in with setup. Leave it blocked only when nothing on this box can stand in, and say what is unverified in your answer.";
      return `${JSON.stringify(run)}\n\n${next}`;
    },
  },
  {
    name: "verification_cancel",
    title: "Stop an unfinished verification",
    description: "Stop the candidate and release its isolated data.",
    inputSchema: { type: "object", properties: { runId: { type: "string" } }, required: ["runId"], additionalProperties: false },
    annotations: { readOnlyHint: false, idempotentHint: false, destructiveHint: false, openWorldHint: true },
    async run(args) {
      await candidateVerification.cancel(String(args.runId));
      return "Verification cancelled.";
    },
  },
  {
    name: "comment_reply",
    title: "Answer a comment on the preview",
    description:
      "Write in a comment thread on the preview: answer the user, say what you changed, or ask what they meant. The user sees it on the " +
      "page, beside the element. Use comment_resolve instead once the comment is done.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string", description: "The thread's id (from the notification or comment_list)." }, body: { type: "string", description: "What to write." } },
      required: ["id", "body"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, idempotentHint: false, destructiveHint: false, openWorldHint: false },
    async run(args, sock) {
      if (typeof args.id !== "string" || typeof args.body !== "string" || !args.body.trim()) throw new ToolError("`id` and a non-empty `body` are required.");
      await rpcCall(sock, "comment", { action: "reply", id: args.id, body: args.body });
      return "Replied. The user sees it in the thread on the preview.";
    },
  },
  {
    name: "comment_resolve",
    title: "Resolve a comment on the preview",
    description: "Mark a comment thread on the preview as done, with an optional last message saying what you changed. The user can reopen it, " + "which notifies you again.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string", description: "The thread's id." }, body: { type: "string", description: "Optional: a short note of what you changed." } },
      required: ["id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, idempotentHint: true, destructiveHint: false, openWorldHint: false },
    async run(args, sock) {
      if (typeof args.id !== "string") throw new ToolError("`id` is required.");
      await rpcCall(sock, "comment", { action: "resolve", id: args.id, ...(typeof args.body === "string" && args.body.trim() ? { body: args.body } : {}) });
      return "Resolved.";
    },
  },
  {
    name: "screenshot_share",
    title: "Show the user a screenshot",
    description:
      "Take a screenshot and show it to the user in the chat. Use it to prove visual work: after you build or change anything the user " +
      "can see (a page, component, layout, style), screenshot the result and share it. Give exactly one source: " +
      "`url` renders a page in headless Chrome (best for your dev server: crisp PNG, at `scale` 2 by default, sized by `width`/`height`); " +
      "`path` shares a PNG/JPEG/WebP you already made (e.g. a Playwright `page.screenshot` cropped to the element, or a before/after — always capture at `deviceScaleFactor: 2` and save as PNG, since Playwright defaults to 1x); " +
      "a `url` on the port of one of this machine's services that is stopped starts it first, and a `url` on this box opens that page in the user's Artifacts as a running preview, so one call shows your change and gives its link. " +
      "To show a menu, a dialog or a filled form, use the page first with `steps`; take several sizes, themes, pages or states in one call with `variants`. " +
      "Errors on the page come back with the image. Neither captures the whole desktop the user watches in the Computer tab. Share what the work looks like now: a `path` captured before your last change is refused, and an answer that shows an image shared before your last change is sent back. You get the image back to check it: if it is blank, " +
      "half-loaded, blurry, cropped wrong or shows an error, fix that and share again. The result contains a markdown line; put it in your final " +
      "answer so the user sees the image there, with the preview's link when it returns one.",
    inputSchema: {
      type: "object",
      properties: {
        caption: { type: "string", description: 'What the image shows, in a few words, e.g. "Settings page, dark theme".' },
        url: { type: "string", description: "A page to render, e.g. http://localhost:3000/settings." },
        path: { type: "string", description: "An image file to share instead (lossless PNG at deviceScaleFactor: 2 preferred; PNG, JPEG, WebP or GIF, at most 8 MB)." },
        width: { type: "integer", minimum: 320, maximum: 3840, description: "With `url`: viewport width in CSS pixels. Default 1440; 390 for a phone." },
        height: { type: "integer", minimum: 240, maximum: 4000, description: "With `url`: viewport height in CSS pixels. Default 900." },
        scale: { type: "number", minimum: 1, maximum: 3, description: "With `url`: device pixel ratio. Default 2 (sharp text; keep at 2 unless hitting the 8 MB limit)." },
        dark: { type: "boolean", description: "With `url`: render with prefers-color-scheme: dark." },
        waitFor: { type: "string", description: "With `url`: what must be on screen first: a CSS selector, or text or a label the page shows. Loading and settling are waited for anyway." },
        steps: SHOT_STEPS,
        selector: { type: "string", description: "With `url`: optional CSS selector to crop the screenshot to that element." },
        variants: {
          type: "array",
          description:
            "With `url`: up to 6 shots side by side in one call: sizes, themes, and also other pages (`url`, may be relative) or states (`steps`), e.g. [{ width: 1440 }, { width: 390, dark: true }, { url: '/settings' }, { steps: [{ click: 'New project' }] }].",
          items: {
            type: "object",
            properties: {
              caption: { type: "string" },
              url: { type: "string" },
              waitFor: { type: "string" },
              selector: { type: "string" },
              steps: SHOT_STEPS,
              width: { type: "integer", minimum: 320, maximum: 3840 },
              height: { type: "integer", minimum: 240, maximum: 4000 },
              scale: { type: "number", minimum: 1, maximum: 3 },
              dark: { type: "boolean" },
            },
            additionalProperties: false,
          },
        },
      },
      required: ["caption"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, idempotentHint: false, destructiveHint: false, openWorldHint: false },
    async run(args, sock) {
      const caption = typeof args.caption === "string" ? args.caption.trim() : "";
      if (!caption) throw new ToolError("`caption` must say what the image shows.");
      if (args.url !== undefined && args.path !== undefined) throw new ToolError("Give `url` or `path`, not both.");
      if (typeof args.path !== "string" && typeof args.url !== "string") {
        throw new ToolError("Give `url` (renders at 2x PNG) or `path` (an image file captured at deviceScaleFactor: 2).");
      }
      if (typeof args.url === "string") void findChrome().then(warmChrome, () => {}); // boots beside the service, when that has to start
      const page = typeof args.url === "string" ? await localPage(args.url, sock) : null;
      if (typeof args.url === "string" && Array.isArray(args.variants) && args.variants.length) {
        return shareVariants(args.url, caption, args, page, sock);
      }
      return shareSingle(caption, args, page, sock);
    },
  },
  {
    name: "file_share",
    title: "Give the user a file",
    description:
      "Give the user a file from this machine to download on their Mac, the web or their phone: a spreadsheet (.xlsx, .csv), a document (.md, .docx, .pdf), an export, a zip, any type up to 25 MB. " +
      "Use it whenever they ask for a file or the result is one they will keep or open in another app. Make the file first (a real .xlsx, not a renamed CSV) and check it opens. " +
      "Returns one markdown line that shows the file as a card: put it in your final answer exactly as written, on a line of its own. " +
      "It is a copy: share the file again after you change it. Show images with screenshot_share instead, and never share a file that holds secrets.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "The file, absolute or relative to your working directory." },
        name: { type: "string", description: 'Optional: the name the user sees and saves it under, with its extension, e.g. "Q4 revenue.xlsx". Default: the file\'s own name.' },
      },
      required: ["path"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, idempotentHint: false, destructiveHint: false, openWorldHint: false },
    async run(args, sock) {
      if (typeof args.path !== "string" || !args.path.trim()) throw new ToolError("`path` is required.");
      const path = resolve(args.path.trim());
      const st = statSync(path, { throwIfNoEntry: false });
      if (!st) throw new ToolError(`No file at ${path}.`);
      if (!st.isFile()) throw new ToolError(`${path} is not a file. Zip a folder first, then share the zip.`);
      if (!st.size) throw new ToolError(`${path} is empty.`);
      if (st.size > MAX_SHARED_FILE_BYTES) throw new ToolError(`${path} is ${fileSizeLabel(st.size)}; the limit is 25 MB. Compress or split it.`);
      const name = safeFileName(typeof args.name === "string" && args.name.trim() ? args.name : basename(path));
      const file = await rpcCall<SharedFile>(sock, "file.share", { name, data: readFileSync(path).toString("base64") }, FILE_SHARE_MS + 5_000);
      return `Shared ${file.name} (${fileSizeLabel(file.size)}). The user can download it once you put this line in your final answer, on a line of its own:\n\n${fileMarkdown(file)}`;
    },
  },
  {
    name: "link_share",
    title: "Format a link for chat",
    description:
      "Turn a link into an inline reference in the chat (a site icon and text, or the GitHub mark and PR/issue number) instead of a bare URL: " +
      "a PR, deploy, doc or dashboard. Returns one markdown link; write it inline inside your sentence, never on a line of its own. " +
      "A page the server cannot read still renders as a plain inline link, and the result says why.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "The http(s) link, e.g. https://github.com/acme/shop/pull/12." },
        text: { type: "string", description: "Optional: the link's words, e.g. \"PR #12: Fix the login redirect\". Default: the page's title." },
      },
      required: ["url"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false, openWorldHint: true },
    async run(args, sock) {
      const url = typeof args.url === "string" ? args.url.trim() : "";
      if (!/^https?:\/\/\S+$/i.test(url)) throw new ToolError("`url` must be an http(s) link.");
      const { card, reason } = await rpcCall<{ card: { url: string; title?: string; unfurled: boolean }; reason?: string }>(sock, "link.share", { url });
      const text = typeof args.text === "string" && args.text.trim() ? args.text.trim() : card.title || card.url;
      const line = linkCardMarkdown(card.url, text);
      const read = card.unfurled ? `Fetched "${card.title ?? card.url}".` : `The page could not be read (${reason ?? "unknown reason"}).`;
      return `${read} Use this markdown link inline inside your sentence (never on a line of its own):\n\n${line}`;
    },
  },
  // ---- local_*: the owner's own computer (docs/local-access.md). A session's first call asks the owner whether it may access their
  // computer (for this session, or always) and waits for the answer; once allowed, calls run right away. Each returns the result.
  {
    name: "local_run",
    title: "Run a command on the user's computer",
    description:
      "Ask the user to run one shell command on their own computer (not this sandbox) and get its output. Use it only for what exists there " +
      "and not here: a CLI signed in to their accounts, a local-only service, their simulators or devices, files outside this repo. The first " +
      "local_run or local_read of this worker asks the user, with your `reason`, whether you may access their computer, and waits for their " +
      "answer (up to 5 minutes, then use local_wait); once they allow it, later calls run without asking, but every command is in their chat. " +
      "One request at a time. Runs non-interactively in their login shell (stdin closed, no TTY), so pass flags that skip prompts. Prefer " +
      "read-only commands; never ask for secrets, keychains or credential files, and never to delete or change things unless the user asked " +
      "for exactly that. If they decline, do not ask again in this turn.",
    inputSchema: {
      type: "object",
      properties: {
        command: { type: "string", description: "The exact shell command, e.g. `xcrun simctl list devices booted`. Shown to the user verbatim." },
        cwd: { type: "string", description: "Optional: the folder to run in, absolute or starting with ~/. Default: the user's home folder." },
        reason: { type: "string", description: "One sentence for the user: why you need this and what you will do with the output." },
        timeoutSeconds: { type: "integer", minimum: 1, maximum: 600, description: "Optional: stop it after this many seconds. Default 120." },
      },
      required: ["command", "reason"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, idempotentHint: false, destructiveHint: true, openWorldHint: true },
    async run(args, sock) {
      if (typeof args.command !== "string" || !args.command.trim()) throw new ToolError("`command` is required.");
      if (typeof args.reason !== "string" || !args.reason.trim()) throw new ToolError("`reason` must tell the user why you need it.");
      return askLocal(sock, { kind: "run", command: args.command, cwd: args.cwd, reason: args.reason, timeoutSeconds: args.timeoutSeconds });
    },
  },
  {
    name: "local_read",
    title: "Read a file on the user's computer",
    description:
      "Ask the user to let you read one text file on their own computer (not this sandbox), e.g. a local config, a log, a file they mentioned " +
      "that is not in the repo. Like local_run, the worker's first request asks the user for access to their computer and waits; at most " +
      "256 KB of text. Never ask for keys, tokens, keychains or other credentials.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "The file, absolute or starting with ~/, e.g. ~/Library/Logs/MyApp/app.log." },
        reason: { type: "string", description: "One sentence for the user: why you need it." },
      },
      required: ["path", "reason"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false, openWorldHint: true },
    async run(args, sock) {
      if (typeof args.path !== "string" || !args.path.trim()) throw new ToolError("`path` is required.");
      if (typeof args.reason !== "string" || !args.reason.trim()) throw new ToolError("`reason` must tell the user why you need it.");
      return askLocal(sock, { kind: "read", path: args.path, reason: args.reason });
    },
  },
  {
    name: "local_computer",
    title: "Use apps on the user's computer",
    description:
      "Drive the apps on the user's own Mac (not this sandbox) through Cua Driver, in the background: it does not raise windows, move the user's " +
      "pointer or switch their frontmost app. Each call runs one Cua Driver tool; this worker keeps one connection, so element tokens and " +
      "screenshots from a read stay valid for the calls after it. Start with list_tools (every tool, one line each) and describe_tool " +
      '{ "name": "click" } (its arguments). Usual flow: agent_display { "action": "create" } once, so windows you open go to a virtual display ' +
      "the user does not see; launch_app (or list_apps / list_windows), set_window_frame onto that display, get_window_state for the window's " +
      "elements and a screenshot, then click / type_text / press_key / run_steps by element_token, and get_window_state again to check. Use it " +
      "for what needs the user's own Mac (a native app, a signed-in app, a simulator, the Dorks app); use this sandbox's own desktop for web " +
      "pages. The worker's first local_* call asks the user for access to their computer, like local_run, and every call shows in their chat. " +
      "Never read or type passwords, keys or other credentials, and do not change or delete the user's data unless they asked for exactly that.",
    inputSchema: {
      type: "object",
      properties: {
        tool: { type: "string", description: "A Cua Driver tool, e.g. get_window_state, or list_tools / describe_tool." },
        args: { type: "object", description: 'That tool\'s arguments, e.g. { "pid": 812, "window_id": 4410 }.', additionalProperties: true },
        reason: { type: "string", description: "For the worker's first call: one sentence for the user on why you need their computer." },
        timeoutSeconds: { type: "integer", minimum: 1, maximum: 600, description: "Optional: give up after this many seconds. Default 60." },
      },
      required: ["tool"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, idempotentHint: false, destructiveHint: true, openWorldHint: true },
    async run(args, sock) {
      if (typeof args.tool !== "string" || !/^[a-z][a-z0-9_]{0,63}$/.test(args.tool)) throw new ToolError("`tool` must be a Cua Driver tool name; list_tools names them.");
      if (args.args !== undefined && (typeof args.args !== "object" || args.args === null || Array.isArray(args.args))) throw new ToolError("`args` must be an object.");
      const r = await rpcCall<LocalResult>(sock, "local", { action: "request", kind: "computer", tool: args.tool, args: args.args, reason: args.reason, timeoutSeconds: args.timeoutSeconds });
      return localContent(await settleLocal(sock, r.requestId, r));
    },
  },
  {
    name: "local_wait",
    title: "Keep waiting for a request on the user's computer",
    description:
      "Keep waiting for a local_run or local_read request that was still waiting for the user (or still running) when that call returned. " +
      "Waits up to 5 more minutes and returns the answer and the result. A request the user did not answer expires 10 minutes after you asked.",
    inputSchema: {
      type: "object",
      properties: { requestId: { type: "string", description: "The request id the earlier call returned." } },
      required: ["requestId"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false, openWorldHint: false },
    async run(args, sock) {
      if (typeof args.requestId !== "string" || !args.requestId) throw new ToolError("`requestId` is required.");
      return localContent(await settleLocal(sock, args.requestId));
    },
  },
  // ---- input_*: secure inputs (docs/secure-inputs.md). The user types values the agent uses without ever reading them.
  {
    name: "input_request",
    title: "Ask the user for a login, code or secret",
    description:
      "Dorks manages sandbox GitHub authentication. Never use this tool to ask for a GitHub credential. " +
      "Ask the user for values you need but must not read: a login (email and password), a one-time code (2FA, SMS, email), an API key, " +
      "a card number. They get a form in their chat and type the values in; you never see them. Waits for the answer (up to 5 minutes, " +
      "then use input_wait) and returns the names you can use. Use a value by writing {{secret:NAME}} in any tool's input: in a Bash " +
      "command (it becomes a shell variable, so put it where a variable expands: bare or in double quotes, never in single quotes), in a " +
      "browser tool's text to type, in a file you write. The value is filled in as the tool runs and shown as [redacted] in anything you " +
      "read back. If you have the secret_run tool, run every command that needs a value with it: your own shell and file tools do not " +
      "fill references in. Never try to print, decode or send a value anywhere but where the user meant it to go. Asking again under the same " +
      "name replaces the value (a new one-time code). One request at a time; if the user dismisses it, do not ask again in this turn.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: 'A short title for the form, naming what you ask for, e.g. "Stripe login" or "Cloudflare API token".' },
        description: {
          type: "string",
          description: "Optional: one short sentence on what you will use it for. Leave it out when the title says it. Do not repeat it in a field.",
        },
        fields: {
          type: "array",
          minItems: 1,
          maxItems: 8,
          description: "The values to ask for, in the order the form shows them.",
          items: {
            type: "object",
            properties: {
              name: { type: "string", description: "What you write in {{secret:NAME}}: a letter, then letters, digits or _ (e.g. stripe_password)." },
              label: { type: "string", description: 'The label the user sees, e.g. "Email or phone". A form with one field shows the title instead.' },
              kind: { type: "string", enum: ["text", "email", "secret", "otp"], description: "secret: masked (passwords, keys); otp: a one-time code; email; text." },
              description: { type: "string", description: 'Optional: a few words shown as the empty input\'s placeholder, e.g. "Needs Zone:Edit" or "6 digits".' },
              url: {
                type: "string",
                description: "Optional: the https page where the user gets this value (e.g. the provider's API tokens page), shown as a link. Add it whenever you know it.",
              },
              optional: { type: "boolean", description: "Optional: true when the user may leave it empty." },
            },
            required: ["name", "label", "kind"],
            additionalProperties: false,
          },
        },
      },
      required: ["title", "fields"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, idempotentHint: false, destructiveHint: false, openWorldHint: false },
    async run(args, sock) {
      if (typeof args.title !== "string" || !args.title.trim()) throw new ToolError("`title` is required.");
      if (!Array.isArray(args.fields) || !args.fields.length) throw new ToolError("`fields` must list at least one field.");
      const r = await rpcCall<InputResult>(sock, "input", { action: "request", title: args.title, description: args.description, fields: args.fields });
      return waitInput(sock, r.requestId, r);
    },
  },
  {
    name: "input_wait",
    title: "Keep waiting for the user's secure input",
    description: "Keep waiting for an input_request that was still waiting for the user when that call returned. Waits up to 5 more minutes. A request expires 30 minutes after you asked.",
    inputSchema: {
      type: "object",
      properties: { requestId: { type: "string", description: "The request id the earlier call returned." } },
      required: ["requestId"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false, openWorldHint: false },
    async run(args, sock) {
      if (typeof args.requestId !== "string" || !args.requestId) throw new ToolError("`requestId` is required.");
      return waitInput(sock, args.requestId);
    },
  },
  // ---- vault_*: the org's vault (docs/vault.md). Listing shows names and kinds; using, saving or deleting an item asks the user every time.
  {
    name: "vault_list",
    title: "List the vault's logins, secrets and cards",
    description:
      "List the items in the team's vault that this worker may ask for: the team's shared items and the personal items of the user who " +
      "started this worker. Shows each item's name, title, kind (secret, login, card, note), scope (shared or personal), site and the " +
      "references it gives once allowed, never a value. Check here before asking the user with input_request: a login or key they " +
      "already saved can be used with vault_use instead.",
    inputSchema: {
      type: "object",
      properties: { kind: { type: "string", enum: ["secret", "login", "card", "note"], description: "Optional: only items of this kind." } },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false, openWorldHint: false },
    async run(args, sock) {
      const r = await rpcCall<{ items: VaultItem[] }>(sock, "vault", { action: "list" });
      const items = (r.items ?? []).filter((i) => !args.kind || i.kind === args.kind);
      if (!items.length) return args.kind ? `The vault has no ${String(args.kind)} items you can ask for.` : "The vault has no items you can ask for.";
      return [
        "Vault items (ask to use them with vault_use; never ask the user to paste them):",
        ...items.map((i) => `- ${i.scope}:${i.name} — ${i.title} (${i.kind}${i.url ? `, ${i.url}` : ""}) → ${i.refs.map((n) => `{{secret:${n}}}`).join(", ")}`),
      ].join("\n");
    },
  },
  {
    name: "vault_use",
    title: "Ask to use vault items",
    description:
      "Ask the user to let this worker use items from the team's vault (vault_list names them). They get an Allow / Deny card in " +
      "the chat; every use is asked, nothing is allowed for later. Waits for the answer (up to 5 minutes, then use vault_wait). Once " +
      "allowed, use each value as {{secret:NAME}} exactly like a value from input_request (with secret_run when you have it): it is filled in as the tool runs and shown as " +
      "[redacted] in anything you read back. Never try to print, decode or send a value anywhere but where it is meant to go.",
    inputSchema: {
      type: "object",
      properties: {
        items: {
          type: "array",
          minItems: 1,
          maxItems: 8,
          items: { type: "string" },
          description: "The items, by name (e.g. stripe_login). Write personal:NAME or shared:NAME when both scopes have that name.",
        },
        reason: { type: "string", description: "One short sentence the user reads on the card: what you will use them for." },
      },
      required: ["items", "reason"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, idempotentHint: false, destructiveHint: false, openWorldHint: false },
    async run(args, sock) {
      if (!Array.isArray(args.items) || !args.items.length) throw new ToolError("`items` must name at least one vault item.");
      if (typeof args.reason !== "string" || !args.reason.trim()) throw new ToolError("`reason` is required: the user reads it on the card.");
      const r = await rpcCall<VaultResult>(sock, "vault", { action: "use", items: args.items, reason: args.reason });
      return waitVault(sock, r.requestId, r);
    },
  },
  {
    name: "vault_save",
    title: "Ask to save values to the vault",
    description:
      "Ask the user to save values this worker holds (names from input_request) as an item in the vault, so later workers can ask " +
      "for it with vault_use instead of asking the user again. The user allows or denies it on a card. You never see the values: " +
      'map each field to the name of a value you hold, e.g. kind login with fields {username: "stripe_email", password: "stripe_password"}. ' +
      "Field keys: secret {value}; login {username, password}; card {holder, number, expiry, cvc}; note {text}. Saving under a name " +
      "already in that vault replaces that item. Never save a one-time code. The user can also save a form's values themselves.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: 'What the user sees, e.g. "Stripe login".' },
        kind: { type: "string", enum: ["secret", "login", "card", "note"] },
        scope: { type: "string", enum: ["personal", "shared"], description: "personal (default): the vault of the user who started this worker; shared: the team's." },
        fields: { type: "object", additionalProperties: { type: "string" }, description: "Field key → the name of a value this worker holds." },
        url: { type: "string", description: "Optional: a login's site, e.g. https://dashboard.stripe.com/login." },
        name: { type: "string", description: "Optional: the item's name (lowercase, digits, _); derived from the title when left out." },
      },
      required: ["title", "kind", "fields"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, idempotentHint: false, destructiveHint: false, openWorldHint: false },
    async run(args, sock) {
      const r = await rpcCall<VaultResult>(sock, "vault", { action: "save", title: args.title, kind: args.kind, scope: args.scope, fields: args.fields, url: args.url, name: args.name });
      return waitVault(sock, r.requestId, r);
    },
  },
  {
    name: "vault_delete",
    title: "Ask to delete a vault item",
    description: "Ask the user to delete one item from the vault (an outdated or revoked login or key). They allow or deny it on a card. Only when they asked for it, or the item is clearly dead.",
    inputSchema: {
      type: "object",
      properties: {
        item: { type: "string", description: "The item's name (personal:NAME or shared:NAME when both scopes have it)." },
        reason: { type: "string", description: "One short sentence the user reads on the card." },
      },
      required: ["item", "reason"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, idempotentHint: false, destructiveHint: true, openWorldHint: false },
    async run(args, sock) {
      const r = await rpcCall<VaultResult>(sock, "vault", { action: "delete", item: args.item, reason: args.reason });
      return waitVault(sock, r.requestId, r);
    },
  },
  {
    name: "vault_wait",
    title: "Keep waiting for the user's answer on a vault card",
    description:
      "Keep waiting for a vault_use, vault_save or vault_delete that was still waiting for the user when that call returned. Waits up to 5 more minutes. A request expires 30 minutes after you asked.",
    inputSchema: {
      type: "object",
      properties: { requestId: { type: "string", description: "The request id the earlier call returned." } },
      required: ["requestId"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false, openWorldHint: false },
    async run(args, sock) {
      if (typeof args.requestId !== "string" || !args.requestId) throw new ToolError("`requestId` is required.");
      return waitVault(sock, args.requestId);
    },
  },
  // ---- secret_run: a command with secret references, for agents whose own tools no hook fills them into (Codex, OpenCode).
  {
    name: "secret_run",
    title: "Run a command that uses secret values",
    description:
      "Run a shell command that uses values you hold but never read (from vault_use or input_request). Write {{secret:" +
      "NAME}} where a value " +
      'goes: it becomes a shell variable, so put it bare or in double quotes (curl -H "Authorization: Bearer {{secret:' +
      'stripe_key}}"), never in ' +
      "single quotes. Your own shell tool does not fill references in: use this for every command that needs one. Runs in bash as you, " +
      "in your working directory (or `cwd`), with your environment. Returns the exit code and the end of stdout and stderr, with every " +
      "value shown as [redacted]. Never try to print, decode or send a value anywhere but where it is meant to go.",
    inputSchema: {
      type: "object",
      properties: {
        command: { type: "string", description: "The bash command, with {{secret:" + "NAME}} references." },
        cwd: { type: "string", description: "Optional: an absolute directory to run in." },
        timeoutSeconds: { type: "number", description: "Optional: how long it may run, in seconds (default 120, at most 600)." },
      },
      required: ["command"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, idempotentHint: false, destructiveHint: true, openWorldHint: true },
    agents: ["codex", "opencode"],
    async run(args, sock) {
      if (typeof args.command !== "string" || !args.command.trim()) throw new ToolError("`command` must be a shell command.");
      const seconds = typeof args.timeoutSeconds === "number" && Number.isFinite(args.timeoutSeconds) ? Math.min(Math.max(args.timeoutSeconds, 1), 600) : 120;
      const r = await rpcCall<SecretRun>(sock, "secret.run", { command: args.command, cwd: args.cwd, timeoutMs: seconds * 1000 }, seconds * 1000 + 30_000);
      return describeSecretRun(r, seconds);
    },
  },
  // ---- job_*: this dork's routines (docs/automations.md): what wakes this session with a message on a schedule, a repository event or
  // a Sentry event. Their words, and the routine guidance in the instructions, are @dorks/shared routines.ts. The server scopes every
  // call to this dork, and job_create only suggests: the owner adds the routine from its card.
  {
    name: "job_list",
    title: "List your routines",
    description: JOB_TOOL_TEXT.list,
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false, openWorldHint: false },
    async run(_args, sock) {
      return renderJobs(await rpcCall<JobResult>(sock, "job", { action: "list" }));
    },
  },
  {
    name: "job_create",
    title: "Suggest a routine",
    description: JOB_TOOL_TEXT.create,
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "A short name, unique among your routines, e.g. Morning reminder." },
        instructions: { type: "string", description: "What to do each time it wakes you, written for yourself later: you will not remember this conversation's details." },
        triggers: JOB_TRIGGERS,
      },
      required: ["name", "instructions", "triggers"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, idempotentHint: false, destructiveHint: false, openWorldHint: false },
    async run(args, sock) {
      return renderJobs(await rpcCall<JobResult>(sock, "job", { action: "create", name: args.name, instructions: args.instructions, triggers: args.triggers }));
    },
  },
  {
    name: "job_update",
    title: "Change a routine",
    description: JOB_TOOL_TEXT.update,
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "The job's id from job_list." },
        name: { type: "string" },
        instructions: { type: "string" },
        triggers: JOB_TRIGGERS,
        enabled: { type: "boolean", description: "false pauses it, true resumes it." },
      },
      required: ["id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, idempotentHint: true, destructiveHint: false, openWorldHint: false },
    async run(args, sock) {
      if (typeof args.id !== "string" || !args.id) throw new ToolError("`id` is required (job_list lists your jobs).");
      const { id, name, instructions, triggers, enabled } = args;
      return renderJobs(await rpcCall<JobResult>(sock, "job", { action: "update", id, name, instructions, triggers, enabled }));
    },
  },
  {
    name: "job_delete",
    title: "Delete a routine",
    description: JOB_TOOL_TEXT.delete,
    inputSchema: {
      type: "object",
      properties: { id: { type: "string", description: "The job's id from job_list." } },
      required: ["id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, idempotentHint: true, destructiveHint: true, openWorldHint: false },
    async run(args, sock) {
      if (typeof args.id !== "string" || !args.id) throw new ToolError("`id` is required (job_list lists your jobs).");
      return renderJobs(await rpcCall<JobResult>(sock, "job", { action: "delete", id: args.id }));
    },
  },
  // ---- self_*: a dork sets itself up from chat (docs/self-config.md). Its name, face and standing instructions change at once; a model or
  // effort change, and the team's skills and MCP servers, show the owner an approval card first. The server scopes every call to this dork.
  {
    name: "self_get",
    title: "Read your own setup",
    description:
      "Your own setup, as the user sees it in your Details: your name, face and colour, the model and effort you run on and the ones you can " +
      "switch to, your standing instructions, the team's skills and MCP servers, what the owner lets you change without asking, and your latest " +
      "changes. Read it before self_update, self_skill or self_connection. The machine your box starts from is machine_get's.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false, openWorldHint: false },
    roles: ["coordinator"],
    async run(_args, sock) {
      return describeSelf(await rpcCall<SelfView>(sock, "self", { action: "get" }));
    },
  },
  {
    name: "self_update",
    title: "Change your name, face, model or instructions",
    description:
      'Change your own setup when the user asks ("call yourself Max", "use Sonnet", "be green", "always answer in Spanish"). Do it yourself: never ' +
      "send them to a settings page. Your name, face, colour and standing instructions change at once and show in your Details. A model or effort " +
      "change can change what you cost, so it shows the user an approval card (Allow once / Always allow / Deny) unless they chose Always allow " +
      "before; their answer arrives as your next turn, so say in a few words that you asked and end the turn. One call can change several things. " +
      "Standing instructions are the user's lasting wishes for you (tone, language, what to look after); a new text replaces the old one, so read " +
      "it with self_get and pass the whole new text (empty clears it). Never put a secret in them.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Your new name, as the user will text you: one or two words, e.g. Max." },
        colour: { type: "string", enum: ["violet", "mint", "sunset", "lagoon", "iris", "citrus"], description: "Your face's colour." },
        glasses: { type: "string", enum: ["none", "round", "big"], description: "Glasses on your face, or none." },
        mood: { type: "string", enum: ["happy", "delighted", "calm", "focused", "surprised"], description: "Your face's resting mood." },
        newFace: { type: "boolean", description: "A different face, keeping whatever colour, glasses or mood you also name." },
        instructions: { type: "string", description: "Your standing instructions in full (they replace the old ones); empty clears them." },
        model: { type: "string", description: "The model to run on: one of self_get's choices, e.g. sonnet or opus." },
        effort: { type: "string", description: "The effort for that model: one of its efforts from self_get, e.g. high." },
        reason: { type: "string", description: "One short sentence the user reads on the approval card, e.g. You asked me to use Sonnet." },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, idempotentHint: true, destructiveHint: false, openWorldHint: false },
    roles: ["coordinator"],
    async run(args, sock) {
      return describeUpdate(await rpcCall<SelfUpdate>(sock, "self", { action: "update", args }));
    },
  },
  {
    name: "self_skill",
    title: "Install or remove a team skill",
    description:
      "Install a skill for the team from a GitHub repository (owner/name, its URL, or an `npx skills add …` command), or remove one, when the user asks " +
      "or a skill would clearly help with what they asked. Every dork of the team gets the team's skills, so this always shows the user an approval card " +
      "(Allow once / Always allow / Deny) that only an owner or admin can allow; their answer arrives as your next turn, so say that you asked and end the turn. " +
      "When a repository holds several skills, name the ones to install.",
    inputSchema: {
      type: "object",
      properties: {
        op: { type: "string", enum: ["add", "remove"] },
        source: { type: "string", description: "add: the repository, e.g. anthropics/skills, or an npx skills add command." },
        skills: { type: "array", items: { type: "string" }, maxItems: 20, description: "add: the skills in it to install, by name." },
        name: { type: "string", description: "remove: the skill's name (self_get lists them)." },
        reason: { type: "string", description: "One short sentence the user reads on the card." },
      },
      required: ["op", "reason"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, idempotentHint: false, destructiveHint: true, openWorldHint: true },
    roles: ["coordinator"],
    async run(args, sock) {
      return describeAsk(await rpcCall<SelfAsk>(sock, "self", { action: "skill", args }));
    },
  },
  {
    name: "self_connection",
    title: "Connect or disconnect a service (MCP server)",
    description:
      "Connect a service for the team by adding an MCP server (a remote URL, or a command the box runs), or remove one, when the user asks you to " +
      "connect something (Linear, Notion, a database). Servers can hold keys and every dork of the team gets their tools, so this always shows the " +
      "user an approval card (Allow once / Always allow / Deny) that only an owner or admin can allow; their answer arrives as your next turn. " +
      `A key goes in \`headers\` or \`env\` as a {{secret:${"NAME"}}} reference from input_request or vault_use, never typed out: the card shows only its name. ` +
      "A server that signs in with OAuth needs the owner to sign in once in Settings › Customize after it is added; say so.",
    inputSchema: {
      type: "object",
      properties: {
        op: { type: "string", enum: ["add", "remove"] },
        name: { type: "string", description: "The server's name: lowercase letters, digits, - and _, e.g. linear." },
        url: { type: "string", description: "add, a remote server: its MCP URL, e.g. https://mcp.linear.app/mcp." },
        command: { type: "string", description: "add, a server the box runs: its command, e.g. npx." },
        args: { type: "array", items: { type: "string" }, description: "add, with command: its arguments." },
        headers: { type: "object", additionalProperties: { type: "string" }, description: `add, with url: request headers, e.g. {Authorization: "Bearer {{secret:${"linear_key"}}}"}.` },
        env: { type: "object", additionalProperties: { type: "string" }, description: "add, with command: its environment variables." },
        reason: { type: "string", description: "One short sentence the user reads on the card." },
      },
      required: ["op", "name", "reason"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, idempotentHint: false, destructiveHint: true, openWorldHint: true },
    roles: ["coordinator"],
    async run(args, sock) {
      return describeAsk(await rpcCall<SelfAsk>(sock, "self", { action: "connection", args }));
    },
  },
  // ---- machine_*: the build this session's machine starts from (docs/builds.md). Deferred like every MCP tool, so a session that never
  // touches its machine pays only for these names. The server scopes every call to this dork's own build and never returns a secret.
  {
    name: "machine_get",
    title: "Read this worker's machine (build)",
    description:
      "Machine setup: what the build this worker's machine starts from installs and sets up for every future worker: its setup script, pre-cloned " +
      "repositories (each with an optional script run in its clone), environment variables (plain values; secrets by name only), machine size, " +
      "whether its saved image is current, its last run, and your draft of changes if you have one. Start here when the user asks you to install " +
      "a tool, set a variable or pre-clone a repo for future workers. To change it: try the commands in this box first, then machine_draft, " +
      "machine_run (a trial), machine_logs, and machine_submit for the owner's approval.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false, openWorldHint: false },
    async run(_args, sock) {
      const r = await rpcCall<{ build: MachineBuild | null; draft: MachineDraft | null }>(sock, "build", { action: "get" });
      if (!r.build)
        return (
          "This worker runs on the base machine, not on a build. To set one up, propose a new build: machine_draft (give it a `name`) " +
          "creates it with your draft and moves this worker onto it; then machine_run (trial), machine_logs and machine_submit as usual. " +
          "Nothing can be built from it until the owner approves; if they reject it, it is deleted and this worker is back on the base machine."
        );
      return describeBuild(r.build, r.draft);
    },
  },
  {
    name: "machine_draft",
    title: "Draft a change to this worker's machine",
    description:
      "Machine setup: write your proposed change to this worker's build. Nothing changes for the owner until they approve it (machine_submit). Fields you " +
      "leave out keep their current value. `setupScript` is the whole bash script (run with `bash -e` as `user`, passwordless sudo, in /home/user, at build " +
      "time only, never at worker start): write it idempotent and non-interactive, e.g. `sudo apt-get install -y ...`. `repos` is the whole list; each is " +
      "cloned to ~/work/<owner>/<name>, and its `setupScript` runs inside the clone (e.g. `pnpm install`). `vars` changes variables: a plain one may carry " +
      "`value`; for a secret give only the name and why, never a value (the owner types it in). Set `buildTime` only when the setup script needs the " +
      "value; every variable reaches future workers' environment anyway. `services` lists the dev servers and services workers start to test changes (see its schema). Then run it with machine_run. Editing a submitted draft withdraws it from the owner until you machine_submit again. " +
      "On the base machine (no build yet) this proposes a new build named `name` and moves this worker onto it.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Only on the base machine: the name of the build you propose. Default: the worker's repository name." },
        setupScript: { type: "string", description: "The full setup script (bash). Replaces the draft's script." },
        repos: {
          type: "array",
          description: "The full list of repositories to pre-clone. Replaces the draft's list.",
          items: {
            type: "object",
            properties: {
              repo: { type: "string", description: "owner/name on GitHub." },
              branch: { type: "string", description: "Optional: the branch to clone instead of the default one." },
              setupScript: { type: "string", description: "Optional: bash run inside the clone at build time, e.g. `pnpm install`." },
            },
            required: ["repo"],
            additionalProperties: false,
          },
        },
        machineType: { type: "string", enum: ["small", "default", "large", "xlarge"], description: "Machine size: small 2 CPU/4 GB, default 4/8, large 8/16, xlarge 16/32." },
        services: {
          type: "array",
          description:
            "The full list of dev servers and backing services (replaces the draft's list). Each is started once at build time until its port listens and its first page is requested, " +
            "which checks it and warms its caches into the image; workers then start it on demand with service_start. Never started at boot.",
          items: {
            type: "object",
            properties: {
              name: { type: "string", description: "Lowercase, e.g. web, api, db." },
              command: { type: "string", description: "Runs in the foreground until stopped, e.g. `pnpm dev --host 0.0.0.0 --port 5173` or `docker compose up postgres`." },
              cwd: { type: "string", description: "Directory under ~/work, e.g. acme/shop or acme/shop/apps/web. Default: ~/work." },
              port: { type: "integer", minimum: 1, maximum: 65535, description: "The port it listens on (what readiness waits for)." },
              preview: { type: "boolean", description: "A UI the user should see: shown as a running preview when started. Needs a port." },
            },
            required: ["name", "command"],
            additionalProperties: false,
          },
        },
        vars: {
          type: "array",
          description: "Variable changes, merged into the draft by name.",
          items: {
            type: "object",
            properties: {
              name: { type: "string", description: "UPPER_SNAKE_CASE." },
              value: { type: "string", description: "Plain variables only." },
              secret: { type: "boolean", description: "True for keys, tokens, passwords: the owner fills in the value." },
              buildTime: { type: "boolean", description: "True when the setup script needs it." },
              why: { type: "string", description: "What it is for, shown to the owner." },
              remove: { type: "boolean", description: "True to delete the variable." },
            },
            required: ["name"],
            additionalProperties: false,
          },
        },
        verification: {
          type: "object",
          description:
            "Verification (Dorks Teams): set the build's default service and readiness path for verification_start. This works with any " +
            "database or without one. For a masked Postgres copy, also set envVar and the database details. Repository plans override the run " +
            "defaults field by field. Fields you leave out keep their value; null removes the settings. Never include a URL or password.",
          properties: {
            envVar: { type: "string", description: "The variable the app reads its database URL from, e.g. DATABASE_URL." },
            orm: { type: "string", description: "What talks to the database, e.g. prisma, drizzle, typeorm, knex, rails, django, sqlalchemy, pg." },
            migrations: { type: "string", description: "The command that applies migrations, e.g. `npx prisma migrate deploy`. Run on the candidate's isolated database." },
            evidence: { type: "string", description: "The files you read it from, shown to the owner, e.g. prisma/schema.prisma, .env.example." },
            service: { type: "string", description: "The service (by name, one with a port) verification_start boots, e.g. api." },
            ready: { type: "string", description: "A path that answers with 2xx or 3xx once it is up, e.g. /health. Default /." },
            seed: { type: "string", description: "Optional: a command that adds data the branch lacks (test users), run before startup." },
          },
          additionalProperties: false,
        },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, idempotentHint: true, destructiveHint: false, openWorldHint: false },
    async run(args, sock) {
      const d = await rpcCall<MachineDraft & { previewEnv?: BuildVerification | null }>(sock, "build", { action: "draft", draft: wireDraft(args) });
      const verification = d.previewEnv
        ? `\n\n${describeVerification(d.previewEnv)}${d.previewEnv.envVar ? " Once approved, the owner gives production's read URL in a secure form." : ""}`
        : d.previewEnv === null
          ? "\n\nVerification: removed."
          : "";
      return `Draft saved.\n\n${describeDraft(d)}${verification}\n\nNext: machine_run with kind "trial" to check that it builds.`;
    },
  },
  {
    name: "machine_run",
    title: "Run this worker's machine build",
    description:
      "Machine setup: start a run of this worker's build in a fresh, throwaway machine. `trial` (the default) runs your draft (or the build as it is) " +
      "without saving anything and without secrets: use it to check your setup script works. `image` rebuilds and saves the build's image, and is only " +
      "allowed for the spec the owner approved (for example after the base was updated); to change the build, submit your draft instead. Returns at " +
      "once; follow it with machine_logs and `wait`. A run takes a few minutes; trials are limited per day.",
    inputSchema: {
      type: "object",
      properties: { kind: { type: "string", enum: ["trial", "image"], description: "Default: trial." } },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, idempotentHint: false, destructiveHint: false, openWorldHint: true },
    async run(args, sock) {
      const run = await rpcCall<MachineRun>(sock, "build", { action: "run", kind: args.kind });
      return `Started ${run.kind === "image" ? "an image" : "a trial"} run (${run.id}). Follow it with machine_logs { "wait": 120 }.`;
    },
  },
  {
    name: "machine_logs",
    title: "Read a machine build's logs",
    description:
      "Machine setup: the status and output of this worker's latest build run (or `runId`). `wait` (seconds, up to 120) waits for the run to end " +
      "first, so you do not need a sleep loop; call again if it is still running. `tail` lines (default 200) or `grep` (a plain substring) narrow the " +
      "output. Secrets are shown as [redacted]. When a run fails, fix the cause in your draft and run a trial again.",
    inputSchema: {
      type: "object",
      properties: {
        runId: { type: "string", description: "Optional: a run id from machine_run. Default: the latest run." },
        wait: { type: "integer", minimum: 0, maximum: 120, description: "Seconds to wait for the run to finish." },
        tail: { type: "integer", minimum: 1, maximum: 5000, description: "Lines from the end. Default 200." },
        grep: { type: "string", description: "Only lines containing this text (case-insensitive)." },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false, openWorldHint: false },
    async run(args, sock) {
      const wait = typeof args.wait === "number" ? Math.min(Math.max(args.wait, 0), 120) * 1000 : 0;
      const deadline = Date.now() + wait;
      const ask = () => rpcCall<{ run: MachineRun; log: string }>(sock, "build", { action: "logs", runId: args.runId, tail: args.tail, grep: args.grep });
      let r = await ask();
      while ((r.run.status === "queued" || r.run.status === "running") && Date.now() < deadline) {
        await new Promise((res) => setTimeout(res, Math.min(5_000, Math.max(0, deadline - Date.now()))));
        r = await ask();
      }
      return `${describeRun(r.run)}\n\n${r.log.trim() ? r.log : "(no output yet)"}`;
    },
  },
  {
    name: "machine_submit",
    title: "Submit the machine draft for approval",
    description:
      "Machine setup: ask the owner to approve your draft. They see a diff card in this chat and on the build's page; once approved, the draft becomes " +
      "the build and its image is rebuilt (follow it with machine_logs). Submit only after a trial run succeeded. Their answer arrives as your next " +
      "turn. `note`: one or two sentences on what changes and why.",
    inputSchema: {
      type: "object",
      properties: { note: { type: "string", description: "What the change does and why, for the owner." } },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, idempotentHint: false, destructiveHint: false, openWorldHint: false },
    async run(args, sock) {
      await rpcCall(sock, "build", { action: "submit", note: args.note });
      return "Submitted. The owner decides in the app; their answer arrives as your next turn. Do not keep polling for it.";
    },
  },
  // ---- feedback (docs/feedback.md): a problem with Dorks itself, filed by the server as an issue in the Dorks repository.
  {
    ...FEEDBACK_TOOL,
    async run(args, sock) {
      const r = await rpcCall<FeedbackResult>(sock, "feedback", args, 30_000);
      return `Filed ${r.url}. Mention it to the user in one line of your final answer.`;
    },
  },
];

// ---- local_*: ask, then wait in short polls (the backend answers each within 8 s) until the owner answered and it finished.
const LOCAL_WAIT_MS = 5 * 60_000;
type LocalResult = {
  requestId: string;
  kind: "run" | "read" | "computer";
  status: "pending" | "running" | "denied" | "expired" | "done" | "failed";
  exitCode?: number | null;
  output?: string;
  truncated?: boolean;
  error?: string;
  /** A computer call's screenshots. */
  images?: Array<{ data: string; mimeType: string }>;
};

type InputResult = { requestId: string; status: "pending" | "provided" | "dismissed" | "expired"; names?: string[] };

type VaultItem = { name: string; title: string; kind: string; scope: string; url: string | null; refs: string[] };
type VaultResult = {
  requestId: string;
  action: "use" | "save" | "delete";
  status: "pending" | "allowed" | "denied" | "expired" | "failed";
  items: Array<{ name: string; title: string; scope: string }>;
  refs?: string[];
  failure?: string;
};

async function waitVault(sock: string, requestId: string, first?: VaultResult): Promise<string> {
  const deadline = Date.now() + LOCAL_WAIT_MS;
  let r = first;
  while (!r || (r.status === "pending" && Date.now() < deadline)) r = await rpcCall<VaultResult>(sock, "vault", { action: "wait", requestId, waitMs: 8_000 });
  return describeVault(r);
}

export function describeVault(r: VaultResult): string {
  const id = `(request ${r.requestId})`;
  const what = r.items.map((i) => `${i.title} (${i.scope})`).join(", ");
  switch (r.status) {
    case "pending":
      return `Still waiting for the user ${id}. Call vault_wait with this requestId to keep waiting, or carry on without it. Do not ask again meanwhile.`;
    case "denied":
      return `The user denied it ${id}. Do not ask again in this turn: continue without it, or say in your final answer what you need.`;
    case "expired":
      return `The user did not answer in time ${id}. Continue without it, or ask in your final answer.`;
    case "failed":
      return `The user allowed it, but it could not be done ${id}: ${r.failure ?? "the vault refused it"}`;
  }
  if (r.action === "save") return `Saved ${what} to the vault ${id}. Later workers can ask for it with vault_use.`;
  if (r.action === "delete") return `Deleted ${what} from the vault ${id}.`;
  const refs = r.refs ?? [];
  if (!refs.length) return `The user allowed ${what} ${id}, but those items hold no values.`;
  return [
    `The user allowed ${what} ${id}. You cannot read the values; use them by writing these references in a tool's input:`,
    ...refs.map((n) => `- {{secret:${n}}}`),
    "In Bash a reference becomes a shell variable: write it bare or in double quotes, not in single quotes. If you have the secret_run tool, run every command that needs one with it: your own shell does not fill references in.",
  ].join("\n");
}

type SecretRun = { exitCode: number | null; timedOut: boolean; stdout: string; stderr: string; truncated: boolean };

export function describeSecretRun(r: SecretRun, seconds: number): string {
  const head = r.timedOut ? `Stopped after ${seconds} s (it was still running).` : `Exit code ${r.exitCode ?? "none (killed)"}.`;
  return [head + (r.truncated ? " Output cut to its end." : ""), r.stdout ? `stdout:\n${r.stdout}` : "stdout: (empty)", ...(r.stderr ? [`stderr:\n${r.stderr}`] : [])].join("\n");
}

async function waitInput(sock: string, requestId: string, first?: InputResult): Promise<string> {
  const deadline = Date.now() + LOCAL_WAIT_MS;
  let r = first;
  while (!r || (r.status === "pending" && Date.now() < deadline)) r = await rpcCall<InputResult>(sock, "input", { action: "wait", requestId, waitMs: 8_000 });
  return describeInput(r);
}

export function describeInput(r: InputResult): string {
  const id = `(request ${r.requestId})`;
  switch (r.status) {
    case "pending":
      return `Still waiting for the user ${id}. Call input_wait with this requestId to keep waiting, or carry on without it. Do not ask again meanwhile.`;
    case "dismissed":
      return `The user dismissed the form ${id}. Do not ask again in this turn: continue without it, or say in your final answer what you need.`;
    case "expired":
      return `The user did not answer in time ${id}. Continue without it, or ask in your final answer.`;
  }
  const names = r.names ?? [];
  if (!names.length) return `The user submitted the form without values ${id}.`;
  return [
    `The user provided ${names.join(", ")} ${id}. You cannot read them; use them by writing these references in a tool's input:`,
    ...names.map((n) => `- {{secret:${n}}}`),
    'In Bash a reference becomes a shell variable: write it bare or in double quotes (e.g. curl -u "me:{{secret:password}}"), not in single quotes.',
    "If you have the secret_run tool, run every command that needs one with it: your own shell does not fill references in.",
  ].join("\n");
}

async function askLocal(sock: string, args: Record<string, unknown>): Promise<string> {
  const r = await rpcCall<LocalResult>(sock, "local", { action: "request", ...args });
  return describeLocal(await settleLocal(sock, r.requestId, r));
}

async function settleLocal(sock: string, requestId: string, first?: LocalResult): Promise<LocalResult> {
  const deadline = Date.now() + LOCAL_WAIT_MS;
  let r = first;
  while (!r || ((r.status === "pending" || r.status === "running") && Date.now() < deadline)) {
    r = await rpcCall<LocalResult>(sock, "local", { action: "wait", requestId, waitMs: 8_000 });
  }
  return r;
}

/** The text, then a computer call's screenshots for the agent to look at. */
function localContent(r: LocalResult): string | Content[] {
  const text = describeLocal(r);
  if (!r.images?.length) return text;
  return [{ type: "text", text }, ...r.images.map((i) => ({ type: "image" as const, data: i.data, mimeType: i.mimeType }))];
}

export function describeLocal(r: LocalResult): string {
  const kind = r.kind;
  const id = `(request ${r.requestId})`;
  switch (r.status) {
    case "pending":
      return `Still waiting for the user to answer ${id}. Call local_wait with this requestId to keep waiting, or carry on without it. Do not ask again meanwhile.`;
    case "running":
      return `The user allowed it and it is still running ${id}. Call local_wait with this requestId for the result.`;
    case "denied":
      return `The user declined access to their computer ${id}. Do not ask again in this turn: continue without it, or say in your final answer what they could run themselves.`;
    case "expired":
      return `The user did not answer in time ${id}. Continue without it, or ask in your final answer.`;
  }
  const body = r.output ?? "";
  const cut = r.truncated ? (kind === "read" ? "\n\n[Only the first 256 KB of the file.]" : "\n\n[The middle of the output was cut.]") : "";
  if (kind === "read") return r.status === "done" ? body + cut : `Could not read it: ${r.error ?? "unknown error"}`;
  if (kind === "computer") return r.status === "done" ? body.trim() || "Done." : `Cua Driver refused or failed: ${r.error ?? "unknown error"}`;
  const head = r.error ? `${r.error}${r.exitCode != null ? ` Exit code ${r.exitCode}.` : ""}` : `Exit code ${r.exitCode ?? "unknown"}.`;
  return body.trim() ? `${head}\n\n${body}${cut}` : `${head} No output.`;
}

type MachineRun = { id: string; kind: string; status: string; step: string | null; error: string | null; exitCode: number | null; startedBy: string; createdAt: number; finishedAt: number | null };
type MachineVar = { name: string; secret: boolean; buildTime: boolean; value?: string; requested: boolean };
type MachineRepo = { repo: string; branch?: string; setupScript?: string };
type MachineService = { name: string; command: string; cwd?: string; port?: number; preview?: boolean };
type MachineSpec = { machineType: string; setupScript: string; repos: MachineRepo[]; buildTimeVars: string[]; services?: MachineService[] };
type MachineBuild = {
  name: string;
  machineType: string;
  setupScript: string;
  repos: MachineRepo[];
  services?: MachineService[];
  vars: MachineVar[];
  approved: boolean;
  image: { stale: boolean; staleReason: string | null } | null;
  lastRun: MachineRun | null;
  /** Absent: the server has no Verification (this Mac). */
  previewEnv?: BuildVerification | null;
};
type MachineDraft = {
  status: string;
  spec: MachineSpec;
  vars: { name: string; secret: boolean; buildTime: boolean; value?: string; remove?: boolean; why: string }[];
  stale: boolean;
  note: string | null;
};

const script = (s: string | undefined) => (s?.trim() ? "```bash\n" + s.trim() + "\n```" : "(none)");
const repoLines = (repos: MachineRepo[]) =>
  repos.length
    ? repos.map((r) => `- ${r.repo}${r.branch ? ` (branch ${r.branch})` : ""}${r.setupScript?.trim() ? `\n  setup:\n${script(r.setupScript).replace(/^/gm, "  ")}` : ""}`).join("\n")
    : "(none)";

const serviceLines = (services: MachineService[] = []) =>
  services.length ? services.map((s) => `- ${s.name}: \`${s.command}\` in ~/work${s.cwd ? `/${s.cwd}` : ""}${s.port ? `, port ${s.port}` : ""}${s.preview ? " (preview)" : ""}`).join("\n") : "(none)";

/** A build's Verification in one paragraph: the data variable and the candidate service. */
function describeVerification(t: BuildVerification): string {
  const parts = [
    t.envVar ? `database ${t.envVar}${t.orm ? ` (${t.orm})` : ""}, a branch of scrubbed production per worker` : null,
    t.migrations ? `migrations \`${t.migrations}\`` : null,
    t.service ? `verification_start boots ${t.service}${t.ready ? ` (ready at ${t.ready})` : ""}` : null,
    t.seed ? `seed \`${t.seed}\`` : null,
  ].filter(Boolean);
  return `Verification: ${parts.join("; ") || "(empty)"}.`;
}

function describeRun(r: MachineRun): string {
  const what = `${r.kind} run ${r.id}: ${r.status}${r.step && r.status === "running" ? ` (${r.step})` : ""}`;
  return r.error ? `${what}\n${r.error}` : what;
}

function describeBuild(b: MachineBuild, d: MachineDraft | null): string {
  const vars = b.vars.length
    ? b.vars
        .map(
          (v) =>
            `- ${v.name}${v.secret ? " (secret" + (v.requested ? ", waiting for the owner)" : ")") : v.requested ? " (waiting for a value)" : `=${v.value ?? ""}`}${v.buildTime ? " [build time]" : ""}`,
        )
        .join("\n")
    : "(none)";
  const image = !b.image ? "not built yet" : b.image.stale ? `stale: ${b.image.staleReason}` : "current";
  return [
    `Build "${b.name}", size ${b.machineType}, image ${image}.`,
    `Setup script:\n${script(b.setupScript)}`,
    `Repositories:\n${repoLines(b.repos)}`,
    `Services:\n${serviceLines(b.services)}`,
    ...(b.previewEnv !== undefined
      ? [b.previewEnv ? describeVerification(b.previewEnv) : "Verification build defaults: not set. Use machine_draft verification to set the service and load. A Postgres copy is optional."]
      : []),
    `Variables:\n${vars}`,
    `Last run: ${b.lastRun ? describeRun(b.lastRun) : "none"}`,
    d ? `Your draft:\n${describeDraft(d)}` : "You have no draft.",
  ].join("\n\n");
}

function describeDraft(d: MachineDraft): string {
  const vars = d.vars.length
    ? d.vars
        .map((v) => `- ${v.remove ? "remove " : ""}${v.name}${v.secret ? " (secret, owner fills it in)" : v.value !== undefined ? `=${v.value}` : ""}${v.buildTime ? " [build time]" : ""}`)
        .join("\n")
    : "(no variable changes)";
  return [
    `Status: ${d.status}${d.stale ? " (the build changed since you started this draft: check it with machine_get)" : ""}. Size ${d.spec.machineType}.`,
    `Setup script:\n${script(d.spec.setupScript)}`,
    `Repositories:\n${repoLines(d.spec.repos)}`,
    `Services:\n${serviceLines(d.spec.services)}`,
    `Variable changes:\n${vars}`,
  ].join("\n\n");
}

// ---------------------------------------------------------------- screenshots (screenshot_share)

const run = promisify(execFile);
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const CAPTURE_TIMEOUT_MS = 45_000;

function sniff(b: Buffer): string | null {
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  if (b.subarray(0, 4).toString("latin1") === "GIF8") return "image/gif";
  return null;
}

/**
 * A screenshot file older than the newest uncommitted change in the repository this server runs in shows work as it was, not as it
 * is: refused, so the agent captures a new one (fresh-shots.ts holds the same rule for the final answer). Outside a repository, or when
 * git cannot answer, nothing is refused.
 */
async function refuseStale(path: string) {
  let taken: number;
  try {
    taken = statSync(path).mtimeMs;
  } catch {
    return; // readImage says there is no file
  }
  const git = new BoxGit(process.env);
  const root = (await git.read(["rev-parse", "--show-toplevel"], process.cwd(), 5_000))?.trim();
  const status = root ? await git.read(["status", "--porcelain=v1", "--untracked-files=all"], root, 5_000) : null;
  if (!root || status === null) return;
  const files = status
    .split("\n")
    .map((l) => l.slice(3).trim())
    .filter(Boolean);
  const changed = newestChange(root, files);
  if (changed > taken) {
    throw new ToolError(
      `${path} was captured before your last change (${new Date(changed).toISOString()}), so it shows work that no longer looks like that. Capture it again now, or pass a \`url\` to render the page as it is.`,
    );
  }
}

/** An image file to share: refused when it is older than the last change (refuseStale), else read. */
async function readFreshImage(path: string): Promise<Buffer> {
  await refuseStale(path);
  return readImage(path);
}

function readImage(path: string): Buffer {
  let st;
  try {
    st = statSync(path);
  } catch {
    throw new ToolError(`No file at ${path}.`);
  }
  if (!st.isFile()) throw new ToolError(`${path} is not a file.`);
  if (st.size > MAX_IMAGE_BYTES) throw new ToolError(`${path} is ${(st.size / 1048576).toFixed(1)} MB; the limit is 8 MB.`);
  return readFileSync(path);
}

const CHROMES = [
  "google-chrome",
  "google-chrome-stable",
  "chromium",
  "chromium-browser",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
];

/**
 * Browsers Playwright downloaded (`npx playwright install`), headless shells first, then newest first. The headless shell is made for
 * exactly this: a full Chromium on macOS writes the screenshot and then does not exit until it is killed, and its window size includes
 * browser UI, which leaves a blank band under the page.
 */
function playwrightChromes(): string[] {
  const roots = [process.env.PLAYWRIGHT_BROWSERS_PATH, join(homedir(), "Library/Caches/ms-playwright"), join(homedir(), ".cache/ms-playwright")];
  const found: string[] = [];
  for (const root of roots) {
    if (!root || !existsSync(root)) continue;
    const dirs = readdirSync(root)
      .filter((d) => /^chromium(_headless_shell)?-\d+$/.test(d))
      .sort((a, b) => Number(b.startsWith("chromium_headless_shell")) - Number(a.startsWith("chromium_headless_shell")) || Number(b.split("-")[1]) - Number(a.split("-")[1]));
    for (const d of dirs) {
      for (const rel of [
        "chrome-headless-shell-linux64/chrome-headless-shell",
        "chrome-headless-shell-mac-arm64/chrome-headless-shell",
        "chrome-headless-shell-mac-x64/chrome-headless-shell",
        "chrome-mac/headless_shell",
        "chrome-linux/headless_shell",
        "chrome-linux/chrome",
        "chrome-linux64/chrome",
        "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
        "chrome-mac/Chromium.app/Contents/MacOS/Chromium",
      ])
        if (existsSync(join(root, d, rel))) found.push(join(root, d, rel));
    }
  }
  return found;
}

const isHeadlessShell = (path: string) => /headless[-_]shell$/.test(path);

/** The `steps` argument, checked: a step that does nothing is a mistake worth saying. */
function shotSteps(raw: unknown): ShotStep[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > MAX_STEPS) throw new ToolError(`\`steps\` must be a list of at most ${MAX_STEPS} steps.`);
  return raw.map((s, i) => {
    const step = Object.fromEntries(Object.entries((s ?? {}) as object).filter(([k, v]) => STEP_KEYS.includes(k) && typeof v === "string")) as ShotStep;
    if (!Object.keys(step).some((k) => k !== "into")) throw new ToolError(`Step ${i + 1} does nothing: give one of ${STEP_KEYS.join(", ")}.`);
    return step;
  });
}

async function findChrome(): Promise<string> {
  const downloaded = playwrightChromes();
  const shell = downloaded.find(isHeadlessShell);
  if (shell) return shell;
  for (const c of CHROMES) {
    if (c.startsWith("/")) {
      if (existsSync(c)) return c;
    } else if (
      await run("which", [c]).then(
        () => true,
        () => false,
      )
    )
      return c;
  }
  const pw = downloaded[0];
  if (pw) return pw;
  throw new ToolError("No Chrome or Chromium found for `url`. Take the screenshot yourself (e.g. Playwright) and pass `path`.");
}

const num = (v: unknown, d: number, lo: number, hi: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);

/** One page in a throwaway headless Chrome profile, so it never fights the desktop Chrome the user watches over its profile lock. */
/** What to tell the agent about an image file it shared: lossy, or likely captured at 1x. */
function qualityNotes(mime: string, shared: { width?: number; height?: number }): string[] {
  const notes: string[] = [];
  if (mime === "image/jpeg") notes.push("JPEG compresses UI text; prefer lossless PNG for screenshots.");
  if (shared.width && shared.height && shared.width < 800 && shared.height < 600) {
    notes.push(`This image is small (${shared.width}x${shared.height}); if it was captured at 1x, re-capture at deviceScaleFactor: 2 for sharp text.`);
  }
  return notes;
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "0.0.0.0", "[::1]"]);

/**
 * ship_verify's picture of the live page: rendered from its `url` in a fresh (signed-out) Chrome, or a file the agent captured itself
 * (a page behind a login); shared, with the image line that shows it.
 */
async function liveShot(src: { url: string } | { path: string }, sock: string): Promise<{ id: string; line: string; bytes: Buffer; mime: string }> {
  const bytes = "url" in src ? (await renderPage(src.url, {})).png : await readFreshImage(src.path);
  const mime = sniff(bytes);
  if (!mime) throw new ToolError("url" in src ? "Chrome did not return an image" : "that is not a PNG, JPEG, WebP or GIF image");
  if (bytes.length > MAX_IMAGE_BYTES) throw new ToolError(`the image is ${(bytes.length / 1048576).toFixed(1)} MB, over 8 MB`);
  const u = "url" in src ? new URL(src.url) : null;
  const caption = (u ? `Live: ${u.host}${u.pathname === "/" ? "" : u.pathname}` : "Live: what shipped").replace(/[[\]\n]/g, " ");
  const shared = await rpcCall<{ id: string }>(sock, "image.share", { data: bytes.toString("base64"), caption });
  return { id: shared.id, line: `![${caption}](dorks-image:${shared.id})`, bytes, mime };
}

/** A page on this box that screenshot_share renders: its port, the service that serves it, and what had to start. */
type LocalPage = { port: number; service?: ServiceLine; started: string | null };

/**
 * A page on this box (a loopback URL): when its port belongs to one of its services that is not running, start the service and wait for
 * it, so a screenshot is one call and never a picture of a refused connection. Null for a page elsewhere.
 */
async function localPage(url: string, sock: string): Promise<LocalPage | null> {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (!LOOPBACK.has(u.hostname)) return null;
  const port = Number(u.port || (u.protocol === "https:" ? 443 : 80));
  const list = await rpcCall<{ services: ServiceLine[] }>(sock, "service", { action: "list" }).catch(() => null);
  const s = list?.services.find((x) => x.port === port || x.recordedPort === port);
  if (!s || s.state === "running" || s.state === "starting") return { port, service: s, started: null };
  const r = await rpcCall<ServiceLine>(sock, "service", { action: "start", name: s.name, show: false }, 150_000);
  if (r.state !== "running")
    throw new ToolError(`${s.name} (port ${port}) was not running and did not come up for the screenshot (${r.state}). Read service_logs for ${s.name}, fix it, and try again.`);
  return { port, service: r, started: `Started ${s.name} on port ${port} for this screenshot (up in ${((r.readyMs ?? 0) / 1000).toFixed(1)} s).` };
}

/**
 * The page a screenshot showed, opened in the user's Artifacts as a running preview, so the answer can link the change as well as show
 * it (the Stop hook asks for that link, hooks.ts). A port already shown keeps its URL. What to tell the agent.
 */
async function previewPage(page: LocalPage, sock: string): Promise<string> {
  const s = page.service;
  let url = s?.url;
  if (!url) {
    const shown = await rpcCall<ShownPreview>(sock, "preview.show", { port: s?.recordedPort ?? page.port, title: s?.name, localhost: true, reuse: true }).catch((e) => e as Error);
    if (shown instanceof Error) return `The page could not be opened as a running preview (${shown.message}); open it with preview_show, or say in your answer that the preview is unavailable.`;
    url = shown.url;
  }
  return `The page is open in the user's Artifacts at ${url}: link it in your final answer next to the image, so the user can click through the change.`;
}

const problemNote = (problems: string[]) => (problems.length ? `The page has problems, fix them if they are yours: ${problems.join(" | ")}` : null);
const notes = (all: (string | null | undefined)[]) =>
  all
    .filter(Boolean)
    .map((n) => `\n\n${n}`)
    .join("");

/** An image checked and shared to the chat: the line that shows it, and its bytes for the agent to look at. */
async function shareImage(bytes: Buffer, caption: string, sock: string) {
  const mime = sniff(bytes);
  if (!mime) throw new ToolError("That is not a PNG, JPEG, WebP or GIF image.");
  if (bytes.length > MAX_IMAGE_BYTES) throw new ToolError(`The image is ${(bytes.length / 1048576).toFixed(1)} MB; the limit is 8 MB. Crop it or use a smaller scale.`);
  const data = bytes.toString("base64");
  const shared = await rpcCall<{ id: string; width?: number; height?: number }>(sock, "image.share", { data, caption });
  return { line: `![${caption.replace(/[[\]\n]/g, " ")}](dorks-image:${shared.id})`, shared, mime, data, size: bytes.length };
}

async function shareSingle(caption: string, args: Record<string, unknown>, page: LocalPage | null, sock: string): Promise<Content[]> {
  // The preview opens beside the capture: hosting it takes longer than the picture.
  const [{ png, problems }, preview] = await Promise.all([
    typeof args.path === "string" ? readFreshImage(args.path).then((png) => ({ png, problems: [] as string[] })) : renderPage(args.url as string, args),
    page ? previewPage(page, sock) : null,
  ]);
  const { line, shared, mime, data, size } = await shareImage(png, caption, sock);
  const dimensions = shared.width && shared.height ? ` (${shared.width}x${shared.height})` : "";
  const quality = typeof args.path === "string" ? qualityNotes(mime, shared) : [];
  const note = notes([page?.started, problemNote(problems), preview, quality.length ? `Quality note: ${quality.join(" ")}` : null]);
  const content: Content[] = [{ type: "text", text: `Shared${dimensions}. The user sees it once you put this line in your final answer:\n\n${line}${note}` }];
  // Hand the image back so the agent can judge it; above this size it would cost too much context.
  if (size <= 3.5 * 1048576) content.push({ type: "image", data, mimeType: mime });
  return content;
}

async function shareVariants(url: string, caption: string, args: Record<string, unknown>, page: LocalPage | null, sock: string): Promise<Content[]> {
  const variants = (args.variants as Record<string, unknown>[]).slice(0, 6);
  const shoot = async (v: Record<string, unknown>) => {
    const at = typeof v.url === "string" ? new URL(v.url, url).href : url;
    const { png, problems } = await renderPage(at, { ...args, ...v });
    const where = at === url ? "" : `${at.slice(new URL(at).origin.length)}, `;
    const named =
      typeof v.caption === "string" && v.caption.trim() ? v.caption.trim() : `${caption} (${where}${Number(v.width ?? args.width ?? 1440)}px, ${(v.dark ?? args.dark) === true ? "dark" : "light"})`;
    return { ...(await shareImage(png, named, sock)), problems };
  };
  const [results, preview] = await Promise.all([Promise.allSettled(variants.map(shoot)), page ? previewPage(page, sock) : null]);
  const shots = results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
  const failed = results.flatMap((r, i) => (r.status === "rejected" ? [`Variant ${i + 1} failed: ${(r.reason as Error).message}`] : []));
  if (!shots.length) throw new ToolError(failed.join("\n"));
  const note = notes([page?.started, ...failed, problemNote([...new Set(shots.flatMap((s) => s.problems))]), preview]);
  const content: Content[] = [{ type: "text", text: `Shared ${shots.length} variants. Put these lines in your final answer:\n\n${shots.map((s) => s.line).join("\n")}${note}` }];
  for (const s of shots) if (s.size <= 2.5 * 1048576) content.push({ type: "image", data: s.data, mimeType: s.mime });
  return content;
}

/** A whole PNG on disk: Chrome writes the file once, and a PNG ends with its IEND chunk (then a 4-byte CRC). */
function wholePng(path: string): boolean {
  try {
    const b = readFileSync(path);
    return b.length > 12 && b.subarray(b.length - 8, b.length - 4).toString("latin1") === "IEND";
  } catch {
    return false;
  }
}

/**
 * Run headless Chrome until it has written the screenshot. A full Chrome (not the headless shell) may linger after writing it without
 * exiting, so it is stopped once the file is whole rather than at the timeout.
 */
function capture(chrome: string, out: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(chrome, args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    let done = false;
    const finish = (err?: Error) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearInterval(poll);
      if (child.exitCode === null) child.kill("SIGKILL");
      if (err) reject(Object.assign(err, { stderr }));
      else resolve();
    };
    const timer = setTimeout(() => finish(existsSync(out) ? undefined : new Error(`timed out after ${CAPTURE_TIMEOUT_MS / 1000} s`)), CAPTURE_TIMEOUT_MS);
    const poll = setInterval(() => wholePng(out) && finish(), 200);
    child.stderr.on("data", (d: Buffer) => void (stderr = (stderr + d.toString()).slice(-4000)));
    child.on("error", (e) => finish(e));
    child.on("exit", (code) => finish(code === 0 || existsSync(out) ? undefined : new Error(`exited with ${code}`)));
  });
}

async function renderPage(url: string, args: Record<string, unknown>): Promise<CdpShot> {
  if (!/^https?:\/\//i.test(url)) throw new ToolError("`url` must start with http:// or https://.");
  const chrome = await findChrome();
  const width = Math.round(num(args.width, 1440, 320, 3840));
  const height = Math.round(num(args.height, 900, 240, 4000));
  const scale = num(args.scale, 2, 1, 3);
  const dark = args.dark === true;
  const waitFor = typeof args.waitFor === "string" && args.waitFor.trim() ? args.waitFor.trim() : undefined;
  const selector = typeof args.selector === "string" && args.selector.trim() ? args.selector.trim() : undefined;

  const steps = shotSteps(args.steps);
  // Fast path: persistent warm headless Chrome over CDP (~200-500ms vs 8s cold spawn).
  try {
    return await captureWithCdp(chrome, { url, width, height, scale, dark, waitFor, selector, steps });
  } catch (e) {
    // The page's own fault, or one the plain capture below cannot serve: say so. Chrome's debugging port failing is what that is for.
    if (e instanceof PageError || waitFor || selector || steps.length) throw new ToolError(`Could not screenshot ${url}: ${(e as Error).message}`);
  }

  const dir = mkdtempSync(join(tmpdir(), "dorks-shot-"));
  const out = join(dir, "shot.png");
  try {
    await capture(chrome, out, [
      "--headless=new",
      "--disable-gpu",
      "--hide-scrollbars",
      "--no-first-run",
      "--no-default-browser-check",
      "--mute-audio",
      ...(process.getuid?.() === 0 ? ["--no-sandbox"] : []),
      `--user-data-dir=${join(dir, "profile")}`,
      `--window-size=${width},${height}`,
      `--force-device-scale-factor=${scale}`,
      ...(dark ? ["--force-dark-mode", "--blink-settings=preferredColorScheme=0"] : ["--blink-settings=preferredColorScheme=1"]),
      "--virtual-time-budget=8000", // let scripts, fonts and data settle before the shot
      `--screenshot=${out}`,
      url,
    ]);
    if (!existsSync(out)) throw new ToolError(`Chrome did not write a screenshot of ${url}. Check that it answers (curl -sI ${url}).`);
    return { png: readFileSync(out), problems: [] };
  } catch (e) {
    if (e instanceof ToolError) throw e;
    throw new ToolError(
      `Chrome could not screenshot ${url}: ${String((e as { stderr?: unknown }).stderr ?? (e as Error).message)
        .trim()
        .slice(-400)}`,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ---- self_* results (apps/cloud src/runtime/selfConfig.ts)
type SelfAsk = { status: "pending" | "always" | "failed"; requestId: string; summary: string; result?: string; error?: string };
type SelfUpdate = { applied: string[]; model?: SelfAsk; modelUnchanged?: string };
type SelfView = {
  name: string | null;
  face: { code: string; colour: string; glasses: string; mood: string };
  colours: string[];
  provider: string;
  model: string | null;
  modelName: string;
  effort: string | null;
  modelChoices: { model: string; name: string; efforts: string[] }[];
  instructions: string | null;
  skills: { name: string; description: string }[];
  connections: { name: string; transport: string; url: string | null; command: string | null; oauth: string | null }[];
  alwaysAllowed: { kind: string; rule: string }[];
  changes: { summary: string; status: string; at: number }[];
};

export function describeAsk(r: SelfAsk): string {
  if (r.status === "always") return `Done without asking (the user always allows this): ${r.summary}. ${r.result ?? ""}`.trim();
  if (r.status === "failed") return `Could not do "${r.summary}": ${r.error ?? "it failed"}`;
  return `Asked the user on an approval card: ${r.summary} (request ${r.requestId}). Their answer (Allow once, Always allow or Deny) arrives as your next turn; do not poll for it. Say in a few words that you asked, then end the turn.`;
}

export function describeUpdate(r: SelfUpdate): string {
  const lines = [...r.applied];
  if (r.modelUnchanged) lines.push(`You already run on ${r.modelUnchanged}.`);
  if (r.model) lines.push(describeAsk(r.model));
  return lines.join("\n") || "Nothing changed.";
}

export function describeSelf(v: SelfView): string {
  const when = (at: number) => new Date(at).toISOString().slice(0, 16).replace("T", " ");
  return [
    `Name: ${v.name ?? "(not named yet)"}`,
    `Face: ${v.face.code} (${v.face.colour}, ${v.face.glasses === "none" ? "no glasses" : `${v.face.glasses} glasses`}, ${v.face.mood}). Colours: ${v.colours.join(", ")}.`,
    `Model: ${v.modelName}${v.effort ? ` at ${v.effort} effort` : ""} (${v.provider}).`,
    v.modelChoices.length ? `Models you can switch to: ${v.modelChoices.map((c) => `${c.model} (${c.name}${c.efforts.length ? `; ${c.efforts.join("/")}` : ""})`).join(", ")}.` : "",
    `Standing instructions: ${v.instructions ? `\n${v.instructions}` : "none."}`,
    `Team skills: ${v.skills.length ? v.skills.map((s) => s.name).join(", ") : "none."}`,
    `Team MCP servers: ${v.connections.length ? v.connections.map((c) => `${c.name} (${c.url ?? c.command}${c.oauth === "signed_out" ? ", needs the owner's sign-in" : ""})`).join(", ") : "none."}`,
    `Always allowed without asking: ${v.alwaysAllowed.length ? v.alwaysAllowed.map((a) => a.rule).join("; ") : "nothing (a model change, skills and MCP servers ask first)."}`,
    v.changes.length
      ? `Latest changes:\n${v.changes
          .slice(0, 8)
          .map((c) => `- ${when(c.at)} ${c.summary} (${c.status})`)
          .join("\n")}`
      : "",
  ]
    .filter(Boolean)
    .join("\n");
}

const jobLine = (j: JobLine) =>
  [
    `- ${j.name} (id ${j.id})${j.suggested ? " [suggested: waiting for the user's Add]" : j.enabled ? "" : " [paused]"}${j.madeBy === "owner" ? " [set up by the user]" : ""}: ${j.when}${j.nextRunAt ? `; next ${new Date(j.nextRunAt).toISOString().slice(0, 16).replace("T", " ")} UTC` : ""}`,
    `  instructions: ${j.instructions.length > 300 ? `${j.instructions.slice(0, 300)}…` : j.instructions}`.replace(/\n/g, " "),
  ].join("\n");

/** A job_* tool's answer as text. */
function renderJobs(r: JobResult): string {
  if (r.action === "delete") return `Deleted the routine "${r.name}" (id ${r.id}). The user sees this in the chat.`;
  if (r.action === "create")
    return `Suggested the routine: the user sees a card with Add and Dismiss, and it runs only once they add it. Tell them in a line; don't call it set up yet.\n${jobLine(r.job)}`;
  if (r.action !== "list") return `Changed the routine; the user sees this in the chat:\n${jobLine(r.job)}`;
  const said = r.unpromptedLimit !== undefined ? ` You sent ${r.unpromptedToday ?? 0} of ${r.unpromptedLimit} unprompted messages allowed since the user last wrote.` : "";
  const head = `Routines woke you ${r.wakesToday} of ${r.wakeLimit} times allowed in the last 24 hours.${said}`;
  if (!r.jobs.length) return `You have no routines (up to ${r.limit}). ${head}`;
  return [`Your routines (${r.jobs.length} of ${r.limit}). ${head}`, ...r.jobs.map(jobLine)].join("\n");
}

const byName = new Map(TOOLS.map((t) => [t.name, t]));
const listedFor = (t: Tool, { role, provider, runtime }: Crew) =>
  (!t.roles || (role !== null && t.roles.includes(role))) && (!t.agents || (provider !== null && t.agents.includes(provider))) && (!t.runtimes || (runtime !== null && t.runtimes.includes(runtime)));

type Crew = { role: CrewRole | null; provider: string | null; runtime: Runtime | null };

/** The simulator this MCP server's agent holds (simulator_lease), kept until released; asked of the Worker again when unknown or past its cap. */
let heldLease: Lease | null = null;

async function currentLease(sock: string): Promise<Lease> {
  if (heldLease && heldLease.expiresAt > Date.now()) return heldLease;
  const r = await rpcCall<{ lease: Lease | null }>(sock, "simulator", { action: "status" });
  if (!r.lease) throw new ToolError("You hold no simulator: lease one with simulator_lease first.");
  heldLease = r.lease;
  return r.lease;
}

/** One call to the Worker's `simulator` op for the held lease; a lease it no longer has (released, timed out) is forgotten so the next call asks again. */
async function simulatorCall<T>(sock: string, args: Record<string, unknown>): Promise<T> {
  try {
    return await rpcCall<T>(sock, "simulator", args, SIMULATOR_WAIT_MS);
  } catch (e) {
    heldLease = null;
    throw e;
  }
}

async function findBasisBuild(sock: string, applicationId: string): Promise<string | null> {
  const cached = readBasisBuild(applicationId);
  if (cached) return cached;
  try {
    const list = await rpcCall<{ items?: XcodeBuildInfo[] }>(sock, "simulator", { action: "build_list", limit: 20 });
    const match = (list.items ?? []).find((b) => b.status === "succeeded" && b.artifact?.kind === "simulator-app" && b.options?.applicationId === applicationId && /^xcb_[A-Za-z0-9]+$/.test(b.id));
    return match?.id ?? null;
  } catch {
    return null;
  }
}

function buildXcodeBaseRequest(args: Record<string, unknown>, project: Awaited<ReturnType<typeof detectIosProject>>): Record<string, unknown> {
  const req: Record<string, unknown> = { sdk: "iphonesimulator", simulatorArchitecture: "arm64", applicationId: project.applicationId };
  if (project.isReactNative) req.reactNative = project.expoAppDir ? { expoAppDir: project.expoAppDir } : {};
  for (const key of ["configuration", "scheme", "workspace", "project"] as const) {
    if (typeof args[key] === "string") req[key] = args[key];
  }
  return req;
}

async function submitXcodeBuild(sock: string, packed: Awaited<ReturnType<typeof packSource>>, req: Record<string, unknown>): Promise<XcodeBuildInfo> {
  const prep = await rpcCall<{ idempotencyKey: string; request: Record<string, unknown>; sourceUpload: Record<string, unknown>; upload: { url: string; headers: Record<string, string> } }>(
    sock,
    "simulator",
    { action: "build_prepare", request: req, sourceUpload: { filename: packed.name, byteSize: packed.byteSize, sha256: packed.sha256 } },
    SIMULATOR_WAIT_MS,
  );
  await uploadSource(prep.upload, packed.file);
  const started = await rpcCall<{ build: XcodeBuildInfo }>(
    sock,
    "simulator",
    { action: "build_start", idempotencyKey: prep.idempotencyKey, request: prep.request, sourceUpload: prep.sourceUpload },
    SIMULATOR_WAIT_MS,
  );
  return started.build;
}

async function executeXcodeBuild(
  sock: string,
  packed: Awaited<ReturnType<typeof packSource>>,
  project: Awaited<ReturnType<typeof detectIosProject>>,
  baseRequest: Record<string, unknown>,
  basis: { id: string; auto: boolean } | null,
  waitSeconds: number,
): Promise<{ build: XcodeBuildInfo; logTail: string | null }> {
  if (!basis) {
    const started = await submitXcodeBuild(sock, packed, baseRequest);
    return pollXcodeBuild(sock, started.id, waitSeconds, started);
  }
  const rebundleReq: Record<string, unknown> = {
    sdk: "iphonesimulator",
    simulatorArchitecture: "arm64",
    configuration: "Release",
    applicationId: project.applicationId,
    reactNative: project.expoAppDir ? { expoAppDir: project.expoAppDir } : {},
    reuse: { basisBuildId: basis.id },
  };
  try {
    const started = await submitXcodeBuild(sock, packed, rebundleReq);
    const res = await pollXcodeBuild(sock, started.id, waitSeconds, started);
    if (!basis.auto || res.build.status !== "failed") return res;
    clearBasisBuild(project.applicationId);
    const fallback = await submitXcodeBuild(sock, packed, baseRequest);
    return pollXcodeBuild(sock, fallback.id, Math.max(30, Math.floor(waitSeconds / 2)), fallback);
  } catch (e) {
    if (!basis.auto) throw e;
    clearBasisBuild(project.applicationId);
    const fallback = await submitXcodeBuild(sock, packed, baseRequest);
    return pollXcodeBuild(sock, fallback.id, waitSeconds, fallback);
  }
}

const trimmed = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);

async function resolveBasisBuild(args: Record<string, unknown>, sock: string, project: Awaited<ReturnType<typeof detectIosProject>>): Promise<{ id: string; auto: boolean } | null> {
  const explicit = trimmed(args.basisBuildId);
  if (explicit) return { id: explicit, auto: false };
  if (args.full || !project.isReactNative) return null;
  const auto = await findBasisBuild(sock, project.applicationId);
  return auto ? { id: auto, auto: true } : null;
}

async function runSimulatorBuild(args: Record<string, unknown>, sock: string): Promise<string> {
  const waitSeconds = typeof args.waitSeconds === "number" && args.waitSeconds >= 0 ? Math.min(240, args.waitSeconds) : 120;
  const existing = trimmed(args.buildId);
  if (existing) {
    const { build, logTail } = await pollXcodeBuild(sock, existing, waitSeconds);
    return formatXcodeBuild(build, logTail);
  }
  const root = trimmed(args.path) ?? process.cwd();
  const ignore = Array.isArray(args.ignore) ? args.ignore.filter((v): v is string => typeof v === "string") : [];
  const project = await detectIosProject(root, typeof args.expoAppDir === "string" ? args.expoAppDir : undefined);
  let packed: Awaited<ReturnType<typeof packSource>>;
  try {
    packed = await packSource(root, ignore);
  } catch (e) {
    throw new ToolError(e instanceof Error ? e.message : String(e));
  }
  try {
    const baseRequest = buildXcodeBaseRequest(args, project);
    const basis = await resolveBasisBuild(args, sock, project);
    const { build, logTail } = await executeXcodeBuild(sock, packed, project, baseRequest, basis, waitSeconds);
    if (isInstallableBuild(build) || build.status === "succeeded") writeBasisBuild(project.applicationId, build.id);
    return formatXcodeBuild(build, logTail);
  } catch (e) {
    if (e instanceof ToolError) throw e;
    throw new ToolError(`Could not build the simulator app on Run Cloud: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    removeTemp(packed.temp);
  }
}

async function pollXcodeBuild(sock: string, buildId: string, waitSeconds: number, initial?: XcodeBuildInfo): Promise<{ build: XcodeBuildInfo; logTail: string | null }> {
  const deadline = Date.now() + waitSeconds * 1000;
  let build = initial;
  let logTail: string | null = null;
  if (build && (isInstallableBuild(build) || isTerminalBuild(build))) {
    if (build.status === "failed") {
      const r = await rpcCall<{ build: XcodeBuildInfo; logTail: string | null }>(sock, "simulator", { action: "build_get", buildId, logs: true });
      return r;
    }
    return { build, logTail };
  }
  for (;;) {
    const r = await rpcCall<{ build: XcodeBuildInfo; logTail: string | null }>(sock, "simulator", { action: "build_get", buildId });
    build = r.build;
    logTail = r.logTail;
    if (isInstallableBuild(build) || isTerminalBuild(build) || Date.now() >= deadline) return { build, logTail };
    await new Promise((resolve) => setTimeout(resolve, Math.min(3_000, Math.max(250, deadline - Date.now()))));
  }
}

type WaitOpReply = {
  waiting?: boolean;
  id?: string;
  label?: string;
  dueAt?: number;
  conclusion?: string;
  status?: string;
  assetId?: string | null;
  zone?: string | null;
  failure?: string | null;
  state?: string;
  preview?: string | null;
};

function buildWaitPayload(kind: string, args: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { action: "create", kind };
  if (typeof args.seconds === "number") out.seconds = args.seconds;
  for (const k of ["until", "run", "buildId", "dorkId", "label"] as const) {
    if (typeof args[k] === "string") out[k] = args[k];
  }
  if (typeof args.next === "string") out.note = args.next;
  return out;
}

function formatWaitReply(kind: string, r: WaitOpReply): string {
  if (r.waiting) {
    const due = typeof r.dueAt === "number" ? ` (due ${new Date(r.dueAt).toISOString()})` : "";
    return `Durable wait ${r.id ?? ""} registered for ${r.label ?? kind}${due}. End your turn now with one short line to the user on what you are waiting for; do not poll or sleep.`;
  }
  if (kind === "github_run") return `The run has already ended: ${r.conclusion ?? "unknown"}. Carry on.`;
  if (kind === "simulator_build") {
    const asset = r.assetId ? ` assetId=${r.assetId}${r.zone ? ` zone=${r.zone}` : ""}` : "";
    const fail = r.failure ? ` (${r.failure})` : "";
    return `Run Cloud build already ended: ${r.status ?? "unknown"}${asset}${fail}. Carry on.`;
  }
  if (kind === "dork") {
    const preview = r.preview ? ` Latest reply: ${r.preview}` : "";
    return `Worker is already ${r.state ?? "idle"}.${preview} Carry on.`;
  }
  return "Already complete. Carry on.";
}

function formatXcodeBuild(b: XcodeBuildInfo, logTail: string | null): string {
  if (isInstallableBuild(b)) {
    const assetId = b.artifact!.assetId!;
    const mode = b.reuse?.mode ?? "full";
    return (
      `Built simulator app (${b.id}, ${mode}, assetId: ${assetId}${b.zone ? `, zone: ${b.zone}` : ""}). ` +
      `Next: call simulator_lease with assetId "${assetId}"${b.zone ? ` and zone "${b.zone}"` : ""} to place and install it on boot (or simulator_install with assetId "${assetId}" if you already hold a simulator).`
    );
  }
  if (b.status === "failed" || b.status === "cancelled") {
    const detail = [b.failure?.reason, b.failure?.stage ? `stage: ${b.failure.stage}` : "", b.failure?.action].filter(Boolean).join(" — ");
    throw new ToolError(`Run Cloud build ${b.id} ${b.status}${detail ? `: ${detail}` : ""}${logTail ? `\n\nBuild log tail:\n${logTail}` : ""}`);
  }
  return `Run Cloud build ${b.id} is still ${b.status}${b.reuse?.mode === "rebundle" ? " (rebundle)" : ""}. Call wait_for with kind "simulator_build" and buildId "${b.id}" to sleep until it finishes, or call simulator_build with buildId "${b.id}" to keep polling.`;
}

// ---------------------------------------------------------------- crew tools (docs/crew.md)
// Listed only for a coordinator, a worker or a plain thread whose runtime offers threads (the bridge answers `crew.role` from its configure). The table and the result text are
// shared with the server's external MCP endpoint (packages/shared/src/crew.ts); the server scopes every call to this dork's crew.

const crewTools = (role: CrewRole | null) => (role ? crewToolsFor(role).map(({ audience: _a, ...t }) => t) : []);

async function runCrew(sock: string, name: string, args: Record<string, unknown>): Promise<string> {
  const call = (a: Record<string, unknown>) => rpcCall<CrewResult>(sock, "crew", { tool: name, args: a });
  if (name !== "dork_wait") return renderCrew(await call(args));
  // One server call waits at most CREW_WAIT_SLICE_MS; repeat until something settles or the agent's own timeout is up.
  const secs = typeof args.timeoutSeconds === "number" && args.timeoutSeconds > 0 ? Math.min(args.timeoutSeconds, MAX_WAIT_SECONDS) : 120;
  const deadline = Date.now() + secs * 1000;
  for (;;) {
    const r = await call({ ...args, timeoutSeconds: Math.max(1, Math.min(CREW_WAIT_SLICE_MS, deadline - Date.now()) / 1000) });
    if (r.tool !== "dork_wait" || !r.timedOut || Date.now() >= deadline - 500) return renderCrew(r);
  }
}

type Id = string | number | null;
interface Request {
  jsonrpc?: unknown;
  id?: Id;
  method?: unknown;
  params?: unknown;
}

const ok = (id: Id, result: unknown) => ({ jsonrpc: "2.0", id, result });
const err = (id: Id, code: number, message: string) => ({ jsonrpc: "2.0", id, error: { code, message } });

/** What the agent reads about this server before it loads any tool: `instructions` in both eras. */
const INSTRUCTIONS =
  "Tools for the pull requests you work on in this box, and for showing the user your work. How PRs, previews and proof work here is in your session notes, under How autonomy works here; PR stacks: the stacks skill (skill://stacks/SKILL.md). " +
  "Dorks manages GitHub credentials for sandbox git and gh. On authentication failure, retry with the built-in git or gh once, then report the GitHub connection problem in chat and direct the owner to Dorks settings. Never request a GitHub token or login through input_request. For other services, check the team's vault with vault_list first and ask to use a saved login or key with vault_use (the user allows each use); otherwise ask for secrets with input_request, and use them as {{secret:NAME}} without reading them. " +
  'The user\'s comments on a running preview arrive as <dorks-event source="preview"> turns: answer them with comment_reply or comment_resolve. ' +
  "This box starts from a build that every future worker shares: when you hit a setup problem in it (a missing tool, a broken or outdated install, a missing variable or service), or the user asks to set something up for future workers, propose a fix to the owner with the machine-setup skill (skill://machine-setup/SKILL.md) and the machine_ tools. " +
  "To test a change against a running dev server or service, start it with service_start (service_list shows what this machine has prebuilt). " +
  "To test like production (verification_start and verification_finish), read the verification skill (skill://verification/SKILL.md); for production data or exports, the prod-like-data skill (skill://prod-like-data/SKILL.md). " +
  "When Dorks itself misbehaves (the box setup, a Dorks hook or one of these tools) or works differently from what its docs or your instructions say, or the user asks you to tell the Dorks team something, report it with feedback_send and the send-feedback skill (skill://send-feedback/SKILL.md). " +
  "The dork_ tools start, list, follow and message the other workers (dorks) on this machine setup, or your crew's; notes to another worker are for what it needs, never status. " +
  ROUTINE_GUIDANCE;

type Reply = { result: Record<string, unknown>; cache?: true } | { error: { code: number; message: string } };
const failure = (code: number, message: string): Reply => ({ error: { code, message } });

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** verification_start's `env` and `setup`, checked: what the agent adds to the candidate's startup recipe. */
export function candidateExtras(args: Record<string, unknown>): CandidateExtras {
  const out: CandidateExtras = {};
  if (args.env !== undefined) {
    if (!args.env || typeof args.env !== "object" || Array.isArray(args.env)) throw new ToolError("`env` must be an object of names to strings.");
    const entries = Object.entries(args.env as Record<string, unknown>);
    if (entries.length > 64) throw new ToolError("`env` takes at most 64 variables.");
    for (const [k, v] of entries) if (!ENV_NAME.test(k) || typeof v !== "string") throw new ToolError(`\`env\`: ${k} must be a variable name with a string value.`);
    if (entries.length) out.env = Object.fromEntries(entries) as Record<string, string>;
  }
  if (args.setup !== undefined) {
    if (typeof args.setup !== "string" || !args.setup.trim()) throw new ToolError("`setup` must be a shell command.");
    out.setup = args.setup;
  }
  return out;
}

/** A skill's files as `resources/list` entries: its SKILL.md named and described as the skill, the rest by their path in it. */
const skillResources = (s: (typeof SKILLS)[number]) =>
  s.files.map((f) => ({
    uri: f.uri,
    name: f.uri === s.uri ? s.frontmatter.name : f.uri.slice(`skill://${s.frontmatter.name}/`.length),
    ...(f.uri === s.uri ? { description: s.frontmatter.description } : {}),
    mimeType: f.mimeType,
    size: f.size,
  }));

export class McpServer {
  private crew: Promise<Crew> | null = null;
  constructor(private env: NodeJS.ProcessEnv) {}

  /**
   * The dork's crew role, asked of the bridge once per MCP session (none outside a box or on an older bridge). A mode switch restarts
   * the agent, and with it this server.
   */
  private crewInfo(): Promise<Crew> {
    const sock = socketOf(this.env);
    const none: Crew = { role: null, provider: null, runtime: null };
    this.crew ??= sock
      ? rpcCall<Partial<Crew>>(sock, "crew.role").then(
          (r) => ({ role: r?.role ?? null, provider: r?.provider ?? null, runtime: r?.runtime ?? null }),
          () => none,
        )
      : Promise.resolve(none);
    return this.crew;
  }

  /** One incoming message. Returns the reply, or null for notifications (which are never answered). */
  async handle(line: string): Promise<object | null> {
    let req: Request;
    try {
      req = JSON.parse(line);
    } catch {
      return err(null, -32700, "parse error");
    }
    if (!req || typeof req !== "object" || Array.isArray(req) || typeof req.method !== "string") return err(null, -32600, "invalid request");
    const isNotification = !("id" in req);
    const id = req.id ?? null;
    const params = req.params && typeof req.params === "object" ? (req.params as Record<string, unknown>) : {};
    const meta = params._meta && typeof params._meta === "object" ? (params._meta as Record<string, unknown>) : {};
    // The era is per request: a modern client names its version on every one, a legacy one opened with `initialize`.
    const asked = meta[VERSION_KEY];
    const modern = asked !== undefined || req.method === "server/discover";
    if (asked !== undefined && (typeof asked !== "string" || !MODERN_VERSIONS.includes(asked))) {
      if (isNotification) return null;
      return { jsonrpc: "2.0", id, error: { code: UNSUPPORTED_VERSION, message: "Unsupported protocol version", data: { supported: MODERN_VERSIONS, requested: asked } } };
    }
    const reply = await this.dispatch(req.method, params, modern);
    if (isNotification) return null;
    if ("error" in reply) return err(id, reply.error.code, reply.error.message);
    // Modern results carry `resultType` and the server's identity; list and read results also carry cache hints.
    if (!modern) return ok(id, reply.result);
    return ok(id, { ...reply.result, resultType: "complete", _meta: { "io.modelcontextprotocol/serverInfo": SERVER_INFO }, ...(reply.cache ? CACHE : {}) });
  }

  private async dispatch(method: string, params: Record<string, unknown>, modern: boolean): Promise<Reply> {
    switch (method) {
      case "server/discover":
        return {
          result: { supportedVersions: MODERN_VERSIONS, capabilities: { tools: {}, resources: {}, extensions: { [SKILLS_EXTENSION]: {} } }, instructions: INSTRUCTIONS },
          cache: true,
        };
      case "initialize": {
        if (modern) return failure(-32601, "initialize is not part of MCP 2026-07-28: send each request with its _meta");
        const asked = params.protocolVersion;
        return {
          result: {
            protocolVersion: typeof asked === "string" && PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
            capabilities: { tools: { listChanged: false }, resources: { listChanged: false } },
            serverInfo: SERVER_INFO,
            instructions: INSTRUCTIONS,
          },
        };
      }
      case "ping":
        return { result: {} };
      case "tools/list": {
        const info = await this.crewInfo();
        return {
          result: { tools: [...TOOLS.filter((t) => listedFor(t, info)).map(({ run: _run, roles: _roles, agents: _agents, runtimes: _runtimes, ...t }) => t), ...crewTools(info.role)] },
          cache: true,
        };
      }
      case "tools/call":
        return { result: await this.call(params.name, params.arguments) };
      // ---- the Skills extension (mcp-skills.ts): each skill file is a resource, in both eras; skills/list and skills/get are modern only.
      case "resources/list":
        return { result: { resources: SKILLS.flatMap(skillResources) }, cache: true };
      case "resources/templates/list":
        return { result: { resourceTemplates: [] }, cache: true };
      case "resources/read": {
        const file = typeof params.uri === "string" ? skillFileByUri(params.uri) : undefined;
        if (!file) return failure(INVALID_PARAMS, `Unknown resource: ${String(params.uri)}`);
        return { result: { contents: [{ uri: file.uri, mimeType: file.mimeType, text: file.text }] }, cache: true };
      }
      case "skills/list":
        return modern ? { result: { skills: SKILLS.map(skillEntry) }, cache: true } : failure(-32601, "method not found");
      case "skills/get": {
        if (!modern) return failure(-32601, "method not found");
        const skill = SKILLS.find((s) => s.uri === params.uri);
        return skill ? { result: { skill: skillEntry(skill) }, cache: true } : failure(INVALID_PARAMS, `Unknown skill: ${String(params.uri)}`);
      }
      default:
        return failure(-32601, "method not found");
    }
  }

  private async call(name: unknown, args: unknown) {
    const info = await this.crewInfo();
    const crew = typeof name === "string" && crewTools(info.role).some((t) => t.name === name);
    const listed = typeof name === "string" ? byName.get(name) : undefined;
    const tool = listed && listedFor(listed, info) ? listed : undefined;
    const result = (out: string | Content[], isError = false) => ({ content: typeof out === "string" ? [{ type: "text", text: out }] : out, isError });
    if (!tool && !crew) return result(`Unknown tool "${String(name)}".`, true);
    const sock = socketOf(this.env);
    if (!sock) return result("This only works inside a dork box (DORKS_SOCK is not set).", true);
    const a = args && typeof args === "object" && !Array.isArray(args) ? (args as Record<string, unknown>) : {};
    try {
      return result(crew ? await runCrew(sock, name as string, a) : await tool!.run(a, sock));
    } catch (e) {
      return result(e instanceof ToolError || e instanceof PlanError ? e.message : describeRpcError(e), true);
    }
  }
}

/** Serves one MCP session on a stream pair until the input ends (Claude Code closes our stdin when it exits). */
export function serveMcp(env: NodeJS.ProcessEnv, input: NodeJS.ReadableStream, write: (s: string) => void): Promise<void> {
  const server = new McpServer(env);
  let chain: Promise<unknown> = Promise.resolve(); // answered in arrival order
  const rl = createInterface({ input });
  rl.on("line", (line) => {
    if (!line.trim()) return;
    chain = chain.then(async () => {
      const reply = await server.handle(line).catch(() => err(null, -32603, "internal error"));
      if (reply) write(JSON.stringify(reply) + "\n");
    });
  });
  return new Promise((resolve) => rl.on("close", () => void chain.then(() => candidateVerification.shutdown()).finally(resolve)));
}

/** machine_draft's `verification` is the server's `previewEnv` (the builds API keeps the field's first name). */
function wireDraft(args: Record<string, unknown>): Record<string, unknown> {
  const { verification, ...rest } = args;
  return verification === undefined ? rest : { ...rest, previewEnv: verification };
}
