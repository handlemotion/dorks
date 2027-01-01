// Worker-first tool surface for Dorks' external remote MCP server (/mcp).
// External orchestrators (such as Eevee) act as the coordinator themselves: these tools start, inspect,
// message, stop, and archive workers directly without routing through another Dorks coordinator ("nerd").
import {
  MAX_ANSWER_CHARS,
  MAX_WORKER_STARTS_PER_HOUR,
  claudeModelError,
  LOCAL_TARGET,
  MAC_TARGET,
  NO_PROJECT_TARGET,
  prLiveLine,
  workerSaid,
  type ClientEvent,
  type CrewLine,
  type PrLive,
  type PrLiveError,
} from "@dorks/shared";
import { findRosterModel, isRosterRole, preferenceUnmet, ROSTER_CATALOG, RosterModelRefused, ROSTER_ROLES, ROSTER_RUNTIME_INFO, rosterModelName } from "@dorks/shared/roster";
import { MAX_MESSAGE_BYTES } from "../runtime/api";
import { githubRepos } from "../runtime/appRoutes";
import { defaultBuildId } from "../runtime/builds";
import { runtimeEngine, SessionRefused } from "../runtime/engine";
import type { RuntimeEnv } from "../runtime/env";
import { listEvents } from "../runtime/events";
import { dispatch, type SessionRow } from "../runtime/lifecycle";
import { connectedMac } from "../runtime/local";
import { MAX_LIVE_PRS, openPrNumbers, readMany } from "../runtime/prLive";
import { headline, prFields, type SubRow } from "../runtime/prState";
import { subscriptionsBySession } from "../runtime/prStore";
import { rosterPick, startChoice } from "../runtime/roster";
import { macCredentials } from "../runtime/runtimes";
import { shownState, startFailure } from "../runtime/startFailure";
import { rateLimit } from "../util";
import { webOriginOf, type McpPrincipal } from "./oauth";

export interface ExternalMcpToolDef {
  name: string;
  title: string;
  description: string;
  inputSchema: { type: "object"; properties: Record<string, unknown>; required?: string[]; additionalProperties: false };
  annotations: { readOnlyHint: boolean; idempotentHint: boolean; destructiveHint: boolean; openWorldHint: boolean };
}

export interface ExternalToolOutcome {
  text: string;
  structuredContent: Record<string, unknown>;
  isError?: boolean;
}

class ToolError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

type WorkerRow = SessionRow & {
  repo: string | null;
  branch: string | null;
  mode: string;
  model: string | null;
  effort: string | null;
  build_id: string | null;
  location?: string | null;
  created_by: string | null;
  created_by_name: string | null;
  parent_id?: string | null;
  status_note?: string | null;
  needs_you?: string | null;
};

type LivePr = { prLive: PrLive } | { prLiveError: string };
type TurnEnd = Extract<ClientEvent, { type: "turn_complete" }>;

const RO = { readOnlyHint: true, idempotentHint: true, destructiveHint: false, openWorldHint: false };
const WRITE = { readOnlyHint: false, idempotentHint: false, destructiveHint: false, openWorldHint: true };
const IDEMPOTENT_WRITE = { readOnlyHint: false, idempotentHint: true, destructiveHint: false, openWorldHint: false };

const RESTING = new Set(["idle", "sleeping", "error"]);
const EFFORTS = new Set(["low", "medium", "high", "xhigh", "max"]);
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const SHORT_REPO = /^[A-Za-z0-9_.-]+$/;
const PR_ARG = /^(?:https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/pull\/(\d{1,9})(?:[/?#].*)?|(?:([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+))?#?(\d{1,9}))$/i;
const VALID_ID = /^[A-Za-z0-9_-]{1,64}$/;
const LIST_LIMIT = 50;
const LIST_LIVE_MS = 5_000;
const MAX_OPEN_REPOS = 4;

const settled = (r: WorkerRow) => RESTING.has(r.state) && !r.queued;
const clip = (s: string, n = MAX_ANSWER_CHARS) => (s.length > n ? { text: s.slice(0, n), truncated: true } : { text: s });
const workerUrl = (env: RuntimeEnv, ctx: McpPrincipal, id: string) =>
  `${webOriginOf(env)}/${encodeURIComponent(ctx.orgSlug)}/dorks?dork=${encodeURIComponent(id)}`;

export const EXTERNAL_MCP_TOOLS: readonly ExternalMcpToolDef[] = [
  {
    name: "worker_create",
    title: "Start a worker",
    description:
      "Start a coding or research worker in its own Dorks sandbox. It works asynchronously in the background on its own branch of `repo`, verifies its changes, and opens a PR. " +
      "Write `message` as a self-contained brief: the goal, boundaries, what done looks like, and what to report. " +
      "Dorks automatically picks the right build for `repo` and chooses the model and effort from the user's model roster unless you override them. " +
      "Check progress later with `worker_get` or `worker_list`.",
    inputSchema: {
      type: "object",
      properties: {
        message: { type: "string", description: "Complete, self-contained task brief for the worker." },
        repo: {
          type: "string",
          description: "GitHub repository as `owner/name` (or an unambiguous short repo name like `dorks`; use `repo_list` if unsure). Omit for a no-repo research/chat worker.",
        },
        title: { type: "string", description: "Optional short title (auto-generated if omitted)." },
        target: {
          type: "string",
          description:
            "Where the worker runs: omit or 'auto' to pick the build cloning `repo` (recommended); 'mac' for a macOS VM with Xcode; 'local' for the user's connected Mac; 'none' for a base machine with no project; or a build id or name.",
        },
        role: {
          type: "string",
          enum: [...ROSTER_ROLES],
          description: "Kind of task so the user's model roster picks the right model: code, architecture, ui, creative, review, research, computer, specs.",
        },
        model: {
          type: "string",
          description: "Optional model override by name or id (e.g. 'Opus 5.5', 'Neon 4', 'gpt-6.2-sol'). Omit to follow the user's model roster.",
        },
        effort: {
          type: "string",
          enum: ["low", "medium", "high", "xhigh", "max"],
          description: "Optional reasoning effort override. Omit to follow the user's model roster.",
        },
      },
      required: ["message"],
      additionalProperties: false,
    },
    annotations: WRITE,
  },
  {
    name: "worker_list",
    title: "List workers",
    description:
      "List workers in the workspace with their live state, whether they are settled (done with their turn), repo, branch, live GitHub PR status, status note, and a preview of their last answer.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Optional substring filter on worker title or repo." },
        archived: { type: "boolean", description: "List archived workers instead of live ones (default false)." },
      },
      additionalProperties: false,
    },
    annotations: RO,
  },
  {
    name: "worker_get",
    title: "Get worker status and answer",
    description:
      "Get a single worker's current state, live GitHub PR status, and complete final answer from its last finished turn. Cheaper than `worker_read` when you only need the outcome.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Worker id from `worker_create` or `worker_list`." },
      },
      required: ["id"],
      additionalProperties: false,
    },
    annotations: RO,
  },
  {
    name: "worker_read",
    title: "Read worker transcript",
    description:
      "Read a worker's condensed transcript (messages, tool calls by name, answers, errors) oldest first. Page forward with `after` (the `next` cursor from the previous call).",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Worker id from `worker_create` or `worker_list`." },
        after: { type: "integer", description: "Only return entries after this sequence cursor." },
        limit: { type: "integer", minimum: 1, maximum: 200, description: "Entries to return, 1 to 200 (default 60)." },
      },
      required: ["id"],
      additionalProperties: false,
    },
    annotations: RO,
  },
  {
    name: "worker_send",
    title: "Message a worker",
    description:
      "Send a follow-up instruction to an existing worker (wakes it if sleeping, or queues/steers if working). Use this instead of `worker_create` when follow-up work belongs in the same branch or PR.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Worker id from `worker_create` or `worker_list`." },
        message: { type: "string", description: "Follow-up instruction for the worker." },
      },
      required: ["id", "message"],
      additionalProperties: false,
    },
    annotations: WRITE,
  },
  {
    name: "worker_stop",
    title: "Stop a worker's turn",
    description: "Interrupt a worker's currently running turn without archiving or deleting it.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Worker id to interrupt." },
      },
      required: ["id"],
      additionalProperties: false,
    },
    annotations: IDEMPOTENT_WRITE,
  },
  {
    name: "worker_archive",
    title: "Archive or restore a worker",
    description: "Archive a finished worker (puts its sandbox to sleep and removes it from the live list), or pass `archived: false` to restore it.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Worker id." },
        archived: { type: "boolean", description: "True to archive (default), false to restore." },
      },
      required: ["id"],
      additionalProperties: false,
    },
    annotations: IDEMPOTENT_WRITE,
  },
  {
    name: "repo_list",
    title: "List repositories",
    description: "List GitHub repositories (`owner/name`) connected to this Dorks workspace.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Optional case-insensitive filter." },
      },
      additionalProperties: false,
    },
    annotations: RO,
  },
  {
    name: "pr_status",
    title: "Check live PR status",
    description:
      "Read live pull request state, CI checks, review state, and mergeability directly from GitHub. Pass `[\"#123\"]`, `[\"owner/name#123\"]`, PR URLs, or `[\"open\"]`.",
    inputSchema: {
      type: "object",
      properties: {
        prs: {
          type: "array",
          items: { type: "string" },
          description: "PR numbers (#123), owner/name#123, GitHub PR URLs, or ['open'] for all open PRs across active worker repos.",
        },
        repo: { type: "string", description: "Optional `owner/name` default for bare #123 numbers or `open`." },
      },
      required: ["prs"],
      additionalProperties: false,
    },
    annotations: RO,
  },
];

// --- Helpers ---

async function findWorker(env: RuntimeEnv, ctx: McpPrincipal, id: unknown): Promise<WorkerRow> {
  if (typeof id !== "string" || !VALID_ID.test(id)) throw new ToolError("invalid", "id must be a worker id from worker_list");
  const row = await env.DB.prepare(
    `select * from runtime_sessions
     where id = ? and org_id = ? and deleting = 0 and mode != 'nerd'
       and (location != 'local' or created_by = ?)`,
  )
    .bind(id, ctx.orgId, ctx.userId)
    .first<WorkerRow>();
  if (!row) throw new ToolError("not_found", `No worker found with id "${id}". Call worker_list to see available workers.`);
  return row;
}

async function liveHeadlines(env: RuntimeEnv, orgId: string, subs: Map<string, SubRow[]>): Promise<Map<string, LivePr>> {
  const heads = new Map<string, SubRow>();
  for (const [id, rows] of subs) {
    const h = rows.length ? headline(rows) : undefined;
    if (h) heads.set(id, h);
  }
  const key = (r: { repo: string; number: number }) => `${r.repo.toLowerCase()}#${r.number}`;
  const refs = [...new Map([...heads.values()].map((h) => [key(h), { repo: h.repo, number: h.number }])).values()].slice(0, MAX_LIVE_PRS);
  const out = new Map<string, LivePr>();
  if (!refs.length) return out;
  const { prs, errors } = await readMany(env, orgId, refs, LIST_LIVE_MS).catch((e: unknown) => ({
    prs: [] as PrLive[],
    errors: refs.map((r) => ({ ref: key(r), error: e instanceof Error ? e.message : String(e) })),
  }));
  for (const [id, h] of heads) {
    const p = prs.find((x) => key(x) === key(h));
    const e = errors.find((x) => x.ref.toLowerCase() === key(h));
    out.set(id, p ? { prLive: p } : { prLiveError: e?.error ?? "not read" });
  }
  return out;
}

async function lastTurnAnswer(env: RuntimeEnv, r: WorkerRow): Promise<{ outcome: string | null; text: string; at: number; truncated?: boolean } | undefined> {
  try {
    const { events } = await listEvents(env, r.org_id, r.id, { limit: 300 });
    const end = events.find((e) => e.type === "turn_complete") as TurnEnd | undefined;
    if (end) {
      const final = end.finalMessageId ? events.find((e) => e.type === "assistant_message" && e.messageId === end.finalMessageId) : undefined;
      if (final?.type === "assistant_message" && final.text) {
        return { outcome: end.outcome ?? null, at: end.ts, ...clip(final.text) };
      }
    }
  } catch (e) {
    console.error("external-mcp: transcript read failed", e instanceof Error ? e.message : e);
  }
  return r.preview ? { outcome: null, text: r.preview, at: r.replied_at ?? r.last_activity_at } : undefined;
}

function workerSummary(env: RuntimeEnv, ctx: McpPrincipal, r: WorkerRow, subs: SubRow[] = [], live?: LivePr) {
  const failure = startFailure(r) ?? (r.state === "error" && r.last_error ? r.last_error.slice(0, 500) : null);
  return {
    id: r.id,
    title: r.title,
    url: workerUrl(env, ctx, r.id),
    state: shownState(r),
    settled: settled(r) || !!startFailure(r),
    archived: !!r.archived,
    repo: r.repo ?? "",
    branch: r.branch ?? "",
    ...(failure ? { error: failure } : {}),
    ...prFields(subs),
    ...live,
    ...(r.status_note ? { statusNote: r.status_note } : {}),
    ...(r.needs_you ? { needsYou: r.needs_you } : {}),
    ...(r.preview ? { lastAnswer: { outcome: null as string | null, text: r.preview, at: r.replied_at ?? r.last_activity_at } } : {}),
    lastActivityAt: r.last_activity_at,
  };
}

type WorkerSummary = ReturnType<typeof workerSummary>;

const ago = (now: number, at: number) => {
  const s = Math.max(0, Math.round((now - at) / 1000));
  return s < 90 ? `${s}s ago` : s < 5400 ? `${Math.round(s / 60)}m ago` : `${Math.round(s / 3600)}h ago`;
};

function prSummary(w: WorkerSummary): string {
  if ("prLive" in w && w.prLive) {
    const p = w.prLive;
    const parts = [p.state, p.state === "open" && p.mergeable === "conflicting" && "conflicting", p.state === "open" && p.ci !== "none" && `CI ${p.ci}`].filter(Boolean);
    return `live: ${parts.join(", ")}`;
  }
  return `last recorded ${w.prState ?? "unknown"}`;
}

function renderWorkerLine(w: WorkerSummary, now: number, answerChars: number): string {
  const head = `- ${w.title} (id ${w.id}): ${w.state}${w.settled ? ", settled" : ""}${w.archived ? ", archived" : ""}`;
  const status = [w.needsYou && `needs user: ${workerSaid(w.needsYou)}`, !w.needsYou && w.statusNote && `doing: ${workerSaid(w.statusNote)}`].filter(Boolean).join("");
  const failed = w.state === "error" && w.error ? `error: ${w.error}` : "";
  const where = [failed, status, w.repo && `${w.repo}${w.branch ? ` @ ${w.branch}` : ""}`, w.prUrl && `PR ${w.prUrl} (${prSummary(w)})`, `active ${ago(now, w.lastActivityAt)}`, w.url]
    .filter(Boolean)
    .join(" · ");
  const a = w.lastAnswer;
  const answer =
    a && answerChars > 0
      ? `\n  last turn ${a.outcome ?? "ended"}: ${workerSaid(a.text.length > answerChars ? a.text.slice(0, answerChars).trimEnd() + "…" : a.text)}`.replace(/\n(?!  last)/g, "\n    ")
      : "";
  return `${head}\n  ${where}${answer}`;
}

/** Resolves `owner/name` directly, or matches a short repo name unambiguously against the workspace's GitHub repos. */
async function resolveRepoArg(env: RuntimeEnv, orgId: string, raw: unknown): Promise<string | undefined> {
  if (raw === undefined || raw === null || raw === "") return undefined;
  if (typeof raw !== "string") throw new ToolError("invalid", "repo must be a string like owner/name");
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (REPO.test(trimmed)) return trimmed;
  if (!SHORT_REPO.test(trimmed)) throw new ToolError("invalid", "repo must be owner/name (call repo_list to see connected repos)");
  const { repos } = await githubRepos(env, orgId);
  const needle = trimmed.toLowerCase();
  const matches = repos.filter((r) => r.split("/")[1]?.toLowerCase() === needle);
  if (matches.length === 1) return matches[0]!;
  if (matches.length > 1) throw new ToolError("ambiguous_repo", `Multiple repos match "${trimmed}": ${matches.join(", ")}. Pass the full owner/name.`);
  throw new ToolError("unknown_repo", `No connected repository named "${trimmed}". Call repo_list to see available repos.`);
}

async function resolveBuildForRepo(env: RuntimeEnv, orgId: string, repo: string | undefined): Promise<string | undefined> {
  if (!repo) return undefined;
  const { results } = await env.DB.prepare("select id, repos from builds where org_id = ? and image is not null")
    .bind(orgId)
    .all<{ id: string; repos: string | null }>();
  const cloning = results.filter((b) => {
    try {
      return (JSON.parse(b.repos ?? "[]") as { repo?: string }[]).some((x) => x.repo?.toLowerCase() === repo.toLowerCase());
    } catch {
      return false;
    }
  });
  if (!cloning.length) return undefined;
  const def = await defaultBuildId(env, orgId);
  return (cloning.find((b) => b.id === def) ?? cloning[0]!).id;
}

type Placement = { buildId?: string | null; local?: { macId: string }; location?: "mac"; where?: string };

async function resolvePlacement(env: RuntimeEnv, ctx: McpPrincipal, rawTarget: unknown, repo: string | undefined): Promise<Placement> {
  if (rawTarget === undefined || rawTarget === null || rawTarget === "" || rawTarget === "auto") {
    const buildId = await resolveBuildForRepo(env, ctx.orgId, repo);
    const b = buildId ? await env.DB.prepare("select name from builds where org_id = ? and id = ?").bind(ctx.orgId, buildId).first<{ name: string }>() : null;
    return { buildId, ...(b ? { where: `in build ${b.name}` } : {}) };
  }
  if (typeof rawTarget !== "string") throw new ToolError("invalid", "target must be 'auto', 'mac', 'local', 'none', or a build id/name");
  const t = rawTarget.trim();
  if (t === LOCAL_TARGET) {
    const macId = await connectedMac(env, ctx.userId);
    if (!macId) throw new ToolError("refused", "The user's Dorks desktop app is not connected, so a local worker cannot start.");
    return { buildId: null, local: { macId }, where: "on the user's computer (local)" };
  }
  if (t === MAC_TARGET) {
    if (!(await macCredentials(env, ctx.orgId))) {
      throw new ToolError("refused", "Mac workers are not set up for this workspace (Namespace is not connected). Omit target to run on Linux instead.");
    }
    return { buildId: null, location: "mac", where: "on a Mac" };
  }
  if (t === NO_PROJECT_TARGET) {
    if (repo) throw new ToolError("invalid", "target 'none' starts a worker with no project: omit repo, or use target 'auto'");
    return { buildId: null, where: "with no project" };
  }
  // Match by exact build id or case-insensitive build name.
  const b = await env.DB.prepare("select id, name from builds where org_id = ? and (id = ? or lower(name) = lower(?)) limit 1")
    .bind(ctx.orgId, t, t)
    .first<{ id: string; name: string }>();
  if (!b) throw new ToolError("invalid", `No build matching "${t}". Omit target (or pass 'auto') to let Dorks pick the build automatically.`);
  return { buildId: b.id, where: `in build ${b.name}` };
}

function transcriptLine(e: ClientEvent, finals: Set<string>): CrewLine | null {
  const at = { seq: e.seq, at: e.ts };
  switch (e.type) {
    case "user_message":
      return { ...at, kind: "user", text: e.text.slice(0, 4000) };
    case "assistant_message":
      return { ...at, kind: finals.has(e.messageId) ? "answer" : "message", text: e.text.slice(0, finals.has(e.messageId) ? MAX_ANSWER_CHARS : 2000) };
    case "tool_use":
      return e.parentId ? null : { ...at, kind: "tool", text: `${e.name}${e.summary ? `: ${e.summary.slice(0, 200)}` : ""}` };
    case "turn_complete":
      return { ...at, kind: "turn", text: `turn ${e.outcome ?? "ended"}` };
    case "error":
      return { ...at, kind: "notice", text: `error: ${String((e as { message?: unknown }).message ?? "").slice(0, 500)}` };
    default:
      return null;
  }
}

// --- Tool implementations ---

async function workerCreate(env: RuntimeEnv, ctx: McpPrincipal, a: Record<string, unknown>): Promise<ExternalToolOutcome> {
  const message = typeof a.message === "string" ? a.message.trim() : "";
  if (!message) throw new ToolError("invalid", "message is required");
  if (new TextEncoder().encode(message).length > MAX_MESSAGE_BYTES) throw new ToolError("invalid", "message is too long");
  if (a.model !== undefined && (typeof a.model !== "string" || a.model.length > 80)) throw new ToolError("invalid", "model must be a model name or id");
  if (a.role !== undefined && !isRosterRole(a.role)) throw new ToolError("invalid", `role must be one of ${ROSTER_ROLES.join(", ")}`);
  if (a.effort !== undefined && (typeof a.effort !== "string" || !EFFORTS.has(a.effort))) throw new ToolError("invalid", "effort must be low, medium, high, xhigh or max");

  if (!(await rateLimit(env.DB, `mcp-worker-create:${ctx.userId}`, MAX_WORKER_STARTS_PER_HOUR, 3_600_000))) {
    throw new ToolError("limit", `Rate limit reached (${MAX_WORKER_STARTS_PER_HOUR} workers started per hour).`);
  }

  const repo = await resolveRepoArg(env, ctx.orgId, a.repo);
  const place = await resolvePlacement(env, ctx, a.target, repo);

  const pick = place.local
    ? null
    : await rosterPick(env, ctx.orgId, ctx.userId, {
        ...(isRosterRole(a.role) ? { role: a.role } : { message }),
        ...(typeof a.model === "string" ? { model: a.model, strict: true } : {}),
        ...(typeof a.effort === "string" ? { effort: a.effort } : {}),
      }).catch((e: unknown) => {
        if (e instanceof RosterModelRefused) throw new ToolError("roster", e.message);
        throw e;
      });

  if (!pick && typeof a.model === "string") {
    const want = findRosterModel(ROSTER_CATALOG, a.model);
    if (want && want.runtime !== "claude") {
      throw new ToolError("roster", `${want.name} cannot run (${ROSTER_RUNTIME_INFO[want.runtime].via} is not connected).`);
    }
    const modelError = claudeModelError(a.model);
    if (modelError) throw new ToolError("invalid", modelError);
  }

  const choice = pick
    ? startChoice(pick)
    : {
        provider: "claude" as const,
        model: typeof a.model === "string" ? a.model : null,
        effort: typeof a.effort === "string" ? a.effort : null,
        rosterRole: null,
        rosterPrefers: null,
      };

  let id: string;
  try {
    ({ id } = await runtimeEngine(env).startSession(ctx.orgId, {
      mode: repo ? "code" : "chat",
      repo,
      instructions: message,
      title: typeof a.title === "string" ? a.title.slice(0, 120) : "",
      provider: choice.provider,
      model: choice.model,
      effort: choice.effort,
      rosterRole: choice.rosterRole,
      rosterPrefers: choice.rosterPrefers,
      buildId: place.buildId,
      local: place.local ?? null,
      ...(place.location ? { location: place.location } : {}),
      by: { id: ctx.userId, name: ctx.userName },
      accountUser: ctx.userId,
    }));
  } catch (e) {
    if (e instanceof SessionRefused || e instanceof RangeError) throw new ToolError("refused", e.message);
    throw e;
  }

  const row = await env.DB.prepare("select title, state from runtime_sessions where id = ?").bind(id).first<{ title: string; state: string }>();
  const title = row?.title ?? "";
  const url = workerUrl(env, ctx, id);
  const modelName = pick ? pick.name : choice.model ? (rosterModelName(choice.provider, choice.model) ?? choice.model) : undefined;
  const effort = pick ? pick.effort : choice.effort ?? undefined;
  const unmet = pick?.prefers ? preferenceUnmet(pick.prefers, pick.role) : undefined;

  const structuredContent = {
    id,
    title,
    url,
    state: row?.state ?? "creating",
    ...(repo ? { repo } : {}),
    ...(modelName ? { model: modelName } : {}),
    ...(effort ? { effort } : {}),
    ...(pick?.role ? { role: pick.role } : {}),
    ...(place.where ? { where: place.where } : {}),
    ...(unmet ? { note: unmet } : {}),
  };
  const text =
    `Started worker "${title}" (id ${id})` +
    `${repo ? ` in ${repo}` : ""}` +
    `${modelName ? ` on ${modelName}${effort ? ` (${effort} effort)` : ""}` : ""}` +
    `${place.where ? `, ${place.where}` : ""}. ` +
    `It runs asynchronously in the background; check progress with worker_get. Open in Dorks: ${url}` +
    `${unmet ? ` (${unmet})` : ""}`;

  return { text, structuredContent };
}

async function workerList(env: RuntimeEnv, ctx: McpPrincipal, a: Record<string, unknown>): Promise<ExternalToolOutcome> {
  const q = typeof a.query === "string" ? a.query.trim().toLowerCase().slice(0, 100) : "";
  const archived = a.archived === true ? 1 : 0;
  const sql = `select * from runtime_sessions
    where org_id = ? and deleting = 0 and mode != 'nerd'
      and (location != 'local' or created_by = ?)
      and archived = ?
      ${q ? "and (instr(lower(title), ?) > 0 or instr(lower(coalesce(repo, '')), ?) > 0)" : ""}
    order by last_activity_at desc limit ?`;
  const binds = [ctx.orgId, ctx.userId, archived, ...(q ? [q, q] : []), LIST_LIMIT];
  const { results: rows } = await env.DB.prepare(sql).bind(...binds).all<WorkerRow>();
  const subs = await subscriptionsBySession(
    env,
    rows.map((r) => r.id),
  );
  const live = await liveHeadlines(env, ctx.orgId, subs);
  const workers = rows.map((r) => workerSummary(env, ctx, r, subs.get(r.id), live.get(r.id)));
  const now = Date.now();
  const text = workers.length ? workers.map((w) => renderWorkerLine(w, now, 300)).join("\n") : archived ? "No archived workers." : "No active workers.";
  return { text, structuredContent: { workers } };
}

async function workerGet(env: RuntimeEnv, ctx: McpPrincipal, a: Record<string, unknown>): Promise<ExternalToolOutcome> {
  const row = await findWorker(env, ctx, a.id);
  const subs = await subscriptionsBySession(env, [row.id]);
  const live = await liveHeadlines(env, ctx.orgId, subs);
  const summary = workerSummary(env, ctx, row, subs.get(row.id), live.get(row.id));
  const answer = await lastTurnAnswer(env, row);
  const full = { ...summary, ...(answer ? { lastAnswer: answer } : { lastAnswer: undefined }) };
  const lines = [renderWorkerLine({ ...full, lastAnswer: undefined }, Date.now(), 0)];
  if ("prLive" in full && full.prLive) lines.push(`PR now: ${prLiveLine(full.prLive)}`);
  if (full.lastAnswer) {
    lines.push("", `Last turn: ${full.lastAnswer.outcome ?? "ended"}. Final answer:`, workerSaid(full.lastAnswer.text + (full.lastAnswer.truncated ? "\n[truncated]" : "")));
  } else {
    lines.push("", full.settled ? "No finished turn yet." : "Still on its first turn.");
  }
  return { text: lines.join("\n"), structuredContent: { worker: full } };
}

async function workerRead(env: RuntimeEnv, ctx: McpPrincipal, a: Record<string, unknown>): Promise<ExternalToolOutcome> {
  const row = await findWorker(env, ctx, a.id);
  const limit = Math.min(Math.max(Math.trunc(Number(a.limit)) || 60, 1), 200);
  const after = typeof a.after === "number" && Number.isFinite(a.after) ? a.after : undefined;
  const page = await listEvents(env, row.org_id, row.id, after === undefined ? { limit: limit * 4 } : { after, limit: limit * 4 });
  const events = after === undefined ? [...page.events].reverse() : page.events;
  const finals = new Set(events.flatMap((e) => (e.type === "turn_complete" && e.finalMessageId ? [e.finalMessageId] : [])));
  const all = events.flatMap((e) => transcriptLine(e, finals) ?? []);
  const lines = after === undefined ? all.slice(-limit) : all.slice(0, limit);
  const next = lines.at(-1)?.seq ?? events.at(-1)?.seq ?? after ?? 0;
  const hasMore = after !== undefined && (page.hasMore || all.length > limit);
  const text =
    (lines.length ? lines.map((l) => `[${l.seq}] ${l.kind}: ${l.text}`).join("\n") : "Nothing new.") +
    (hasMore ? `\n\nMore available: call worker_read again with after=${next}.` : `\n\n(cursor ${next})`);
  return { text, structuredContent: { id: row.id, lines, next, hasMore } };
}

async function workerSend(env: RuntimeEnv, ctx: McpPrincipal, a: Record<string, unknown>): Promise<ExternalToolOutcome> {
  const row = await findWorker(env, ctx, a.id);
  if (row.archived) throw new ToolError("archived", `Worker "${row.id}" is archived. Unarchive it with worker_archive (archived: false) before messaging it.`);
  const text = typeof a.message === "string" ? a.message.trim() : "";
  if (!text) throw new ToolError("invalid", "message is required");
  if (new TextEncoder().encode(text).length > MAX_MESSAGE_BYTES) throw new ToolError("invalid", "message is too long");
  const cid = crypto.randomUUID().replaceAll("-", "");
  const command = { cid, body: JSON.stringify({ t: "user_message", id: cid, text }), by: ctx.userId };
  const r = await dispatch(env, row.id, { t: "user_message" }, { queued: true, command });
  if (!r || r.rejected) throw new ToolError("archived", "That worker cannot take messages right now.");
  return { text: `Sent message to worker "${row.title}" (id ${row.id}).`, structuredContent: { id: row.id, title: row.title, sent: true } };
}

async function workerStop(env: RuntimeEnv, ctx: McpPrincipal, a: Record<string, unknown>): Promise<ExternalToolOutcome> {
  const row = await findWorker(env, ctx, a.id);
  const cid = crypto.randomUUID().replaceAll("-", "");
  await dispatch(env, row.id, { t: "interrupt" }, { command: { cid, body: JSON.stringify({ t: "interrupt", id: cid }), by: ctx.userId } });
  return { text: `Stopped worker "${row.title}" (id ${row.id}).`, structuredContent: { id: row.id, title: row.title, stopped: true } };
}

async function workerArchive(env: RuntimeEnv, ctx: McpPrincipal, a: Record<string, unknown>): Promise<ExternalToolOutcome> {
  const row = await findWorker(env, ctx, a.id);
  const archived = a.archived !== false;
  await dispatch(env, row.id, { t: archived ? "archive" : "unarchive" });
  return {
    text: `${archived ? "Archived" : "Restored"} worker "${row.title}" (id ${row.id}).`,
    structuredContent: { id: row.id, title: row.title, archived },
  };
}

async function repoList(env: RuntimeEnv, ctx: McpPrincipal, a: Record<string, unknown>): Promise<ExternalToolOutcome> {
  const r = await githubRepos(env, ctx.orgId);
  const q = typeof a.query === "string" ? a.query.trim().toLowerCase() : "";
  const connected = r.auth.state !== "not_connected";
  const repos = r.repos.filter((x) => !q || x.toLowerCase().includes(q)).slice(0, 200);
  const text = repos.length ? repos.join("\n") : connected ? "No matching repositories." : "GitHub is not connected to this workspace.";
  return { text, structuredContent: { repos, connected } };
}

async function prStatus(env: RuntimeEnv, ctx: McpPrincipal, a: Record<string, unknown>): Promise<ExternalToolOutcome> {
  const raw = (Array.isArray(a.prs) ? a.prs : typeof a.prs === "string" ? [a.prs] : []).map((x) => String(x).trim()).filter(Boolean);
  if (!raw.length) throw new ToolError("invalid", 'prs must name at least one PR (#123, owner/name#123, a URL) or be ["open"]');
  const defaultRepo = await resolveRepoArg(env, ctx.orgId, a.repo);

  const { results: workers } = await env.DB.prepare(
    "select * from runtime_sessions where org_id = ? and deleting = 0 and mode != 'nerd' and archived = 0 order by last_activity_at desc limit ?",
  )
    .bind(ctx.orgId, LIST_LIMIT)
    .all<WorkerRow>();
  const subs = [
    ...(
      await subscriptionsBySession(
        env,
        workers.map((w) => w.id),
      )
    ).values(),
  ]
    .flat()
    .sort((x, y) => y.created_at - x.created_at);

  const lower = (s: string) => s.toLowerCase();
  const activeRepos = [...new Set([...workers.flatMap((w) => (w.repo ? [lower(w.repo)] : [])), ...subs.map((s) => lower(s.repo))])];
  const refs = new Map<string, { repo: string; number: number }>();
  const add = (repo: string, number: number) => refs.set(`${lower(repo)}#${number}`, { repo: lower(repo), number });
  const errors: PrLiveError[] = [];
  let openRepos: string[] | undefined;

  for (const item of raw.slice(0, MAX_LIVE_PRS)) {
    if (lower(item) === "open") {
      const repos = (defaultRepo ? [lower(defaultRepo)] : activeRepos).slice(0, MAX_OPEN_REPOS);
      openRepos = repos;
      for (const repo of repos) {
        await openPrNumbers(env, ctx.orgId, repo).then(
          (ns) => ns.forEach((n) => add(repo, n)),
          (e: unknown) => errors.push({ ref: repo, error: e instanceof Error ? e.message : String(e) }),
        );
      }
      for (const s of subs.slice(0, 10)) add(s.repo, s.number);
      continue;
    }
    const m = PR_ARG.exec(item);
    if (!m) {
      errors.push({ ref: item, error: "not a PR: pass #123, owner/name#123, or a GitHub PR URL" });
      continue;
    }
    const number = Number(m[2] ?? m[4]);
    const named = m[1] ?? m[3] ?? defaultRepo;
    const followed = [...new Set(subs.filter((s) => s.number === number).map((s) => lower(s.repo)))];
    const repo = named ?? (followed.length === 1 ? followed[0] : activeRepos.length === 1 ? activeRepos[0] : undefined);
    if (!repo) errors.push({ ref: item, error: `which repository? Pass owner/name#${number} or set repo` });
    else add(repo, number);
  }

  const { prs, errors: unread } = await readMany(env, ctx.orgId, [...refs.values()].slice(0, MAX_LIVE_PRS));
  const allErrors = [...errors, ...unread];
  const lines = [
    ...(prs.length ? ["Live GitHub PR status:"] : []),
    ...[...prs].sort((a, b) => Number(a.state !== "open") - Number(b.state !== "open") || b.number - a.number).map((p) => `- ${prLiveLine(p)}`),
    ...allErrors.map((e) => `- ${e.ref}: ${e.error}`),
    ...(prs.length || allErrors.length ? [] : [openRepos ? "No open PRs found." : "No PRs named."]),
  ];
  return { text: lines.join("\n"), structuredContent: { prs, errors: allErrors, ...(openRepos ? { openRepos } : {}) } };
}

export async function callExternalMcpTool(
  env: RuntimeEnv,
  ctx: McpPrincipal,
  name: string,
  args: Record<string, unknown>,
): Promise<ExternalToolOutcome> {
  try {
    switch (name) {
      case "worker_create":
        return await workerCreate(env, ctx, args);
      case "worker_list":
        return await workerList(env, ctx, args);
      case "worker_get":
        return await workerGet(env, ctx, args);
      case "worker_read":
        return await workerRead(env, ctx, args);
      case "worker_send":
        return await workerSend(env, ctx, args);
      case "worker_stop":
        return await workerStop(env, ctx, args);
      case "worker_archive":
        return await workerArchive(env, ctx, args);
      case "repo_list":
        return await repoList(env, ctx, args);
      case "pr_status":
        return await prStatus(env, ctx, args);
      default:
        throw new ToolError("unknown_tool", `Unknown tool "${name}".`);
    }
  } catch (e) {
    if (e instanceof ToolError) {
      return { text: e.message, structuredContent: { error: { code: e.code, message: e.message } }, isError: true };
    }
    throw e;
  }
}
