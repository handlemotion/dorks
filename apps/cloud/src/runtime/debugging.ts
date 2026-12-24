// Debugging for cloud sessions (handlemotion/dorks docs/debugging.md, apps/server services/debugging.ts): a session's agent reads,
// read-only, what this Worker and Boat know about a session: its state and runtime, its timers and box jobs, the sandbox from outside
// (Boat's state, processes and recorded command output) and its transcript. Its own session always; another session of the same org
// only with a debug ID a member copied from that session's menu (POST /v1/orgs/:org/api/dorks/:id/debug-id) and pasted to it. The ID
// is the permission: a session id alone grants nothing, only its SHA-256 is stored, and it expires after 24 hours.
//
// The Worker reads Boat with the org's credential; the agent never holds it. Everything returned is scrubbed of the secret values the
// target box is given (org secrets, build variables, MCP headers and env), its bridge secret, the Boat key and well-known token shapes.
import { Effect } from "effect";
import { DEFAULT_BASE_URL, makeBoatCall, type BoatCall } from "@dorks/core/boatHttp";
import { commandLog, inspect as boatInspect } from "@dorks/core/boat";
import { bridgeSecret } from "./core";
import type { RuntimeEnv } from "./env";
import { listEvents } from "./events";
import { boatOptionsFor, type Provider } from "./jobs";
import { brainOf } from "./brainRef";
import { inspectNerdContainer, isNerdBoxId } from "./nerdContainerRef";
import { getSession, type SessionRow } from "./lifecycle";
import { buildVarValues } from "./builds";
import { mcpServerConfigs } from "./mcp";
import { getSecret, secretNames } from "./secrets";
import { ownSignInValues } from "./agentAccounts";

export const DEBUG_ID_TTL_MS = 24 * 60 * 60_000;
const DEBUG_ID = /^dbg_[0-9a-f]{32}$/;
const MAX_TRANSCRIPT = 50;
const EVENT_CHARS = 3_000;
const LOG_CHARS = 64 * 1024;
const MIN_SECRET = 8;

export class DebugError extends Error {
  constructor(
    readonly status: number,
    readonly code: "invalid" | "forbidden" | "not_found" | "not_configured" | "failed",
    message: string,
  ) {
    super(message);
  }
}

type Row = SessionRow & {
  repo: string | null;
  branch: string | null;
  model: string | null;
  agent_model?: string | null;
  mode: string;
  build_id: string | null;
  box_provider?: Provider | null;
};

const hashOf = async (id: string) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(id)))].map((b) => b.toString(16).padStart(2, "0")).join("");

const randomHex = (bytes: number) => [...crypto.getRandomValues(new Uint8Array(bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");

/** A new debug ID for a session (the caller checked it is the org's). Expired ones are dropped on the way. */
export async function mintDebugId(env: RuntimeEnv, s: SessionRow, by: string | null): Promise<{ debugId: string; expiresAt: number }> {
  const now = Date.now();
  const debugId = "dbg_" + randomHex(16);
  await env.DB.batch([
    env.DB.prepare("delete from runtime_debug_ids where expires_at <= ?").bind(now),
    env.DB.prepare("insert into runtime_debug_ids (hash, session_id, org_id, created_by, expires_at, created_at) values (?, ?, ?, ?, ?, ?)").bind(
      await hashOf(debugId),
      s.id,
      s.org_id,
      by,
      now + DEBUG_ID_TTL_MS,
      now,
    ),
  ]);
  return { debugId, expiresAt: now + DEBUG_ID_TTL_MS };
}

/** The session an op is about: the caller's own, or the one a live debug ID of the caller's org names. */
async function target(env: RuntimeEnv, caller: SessionRow, debugId: unknown): Promise<Row> {
  let id = caller.id;
  if (debugId !== undefined && debugId !== null && debugId !== "") {
    const raw = typeof debugId === "string" ? debugId.trim() : "";
    const row = DEBUG_ID.test(raw)
      ? await env.DB.prepare("select session_id from runtime_debug_ids where hash = ? and org_id = ? and expires_at > ?")
          .bind(await hashOf(raw), caller.org_id, Date.now())
          .first<{ session_id: string }>()
      : null;
    if (!row) throw new DebugError(403, "forbidden", "That debug ID is unknown or expired. Ask the owner to open that chat's ••• menu, choose Copy, then Debug ID, and paste it to you.");
    id = row.session_id;
  }
  const s = (await getSession(env, id)) as Row | null;
  if (!s || s.deleting || s.org_id !== caller.org_id) throw new DebugError(404, "not_found", "That chat no longer exists.");
  return s;
}

// ---------------------------------------------------------------- scrubbing

/** Well-known token shapes, for secrets this Worker never saw (one the agent was handed, or printed). `$1` keeps a prefix. */
const TOKEN_SHAPES: [RegExp, string][] = [
  [/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, "[redacted]"],
  [/\bsk-(?:ant-)?[A-Za-z0-9_-]{20,}/g, "[redacted]"],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, "[redacted]"],
  [/\bAKIA[0-9A-Z]{16}\b/g, "[redacted]"],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, "[redacted]"],
  [/(\b[Bb]earer\s+)[A-Za-z0-9._~+/=-]{16,}/g, "$1[redacted]"],
  [/([?&](?:_token|token|access_token|key|sig|signature)=)[^&\s"']+/g, "$1[redacted]"],
];

/** Replaces each of `values` (longest first) and the token shapes in a string. */
export function scrubberOf(values: Iterable<string>): (text: string) => string {
  const sorted = [...new Set([...values].filter((v) => v && v.length >= MIN_SECRET))].sort((a, b) => b.length - a.length);
  return (text) => {
    let out = text;
    for (const s of sorted) if (out.includes(s)) out = out.split(s).join("[redacted]");
    for (const [re, to] of TOKEN_SHAPES) out = out.replace(re, to);
    return out;
  };
}

/** What the target's box is given (configure's env, build variables, MCP headers and env), its bridge secret, and the Boat key. */
async function secretValues(env: RuntimeEnv, s: Row, boatKey: string | undefined): Promise<string[]> {
  const out: string[] = [];
  const quiet = <T>(p: Promise<T>, empty: T) => p.catch(() => empty);
  for (const { name } of await quiet(secretNames(env, s.org_id), [])) {
    const v = await quiet(getSecret(env, s.org_id, name), undefined);
    if (v) out.push(v);
  }
  // The sign-ins of the member the session runs for, when it uses their own subscriptions (src/runtime/agentAccounts.ts).
  out.push(...(await quiet(ownSignInValues(env, s.org_id, s.account_user_id), [])));
  if (s.build_id) out.push(...Object.values(await quiet(buildVarValues(env, s.org_id, s.build_id), {} as Record<string, string>)));
  for (const m of await quiet(mcpServerConfigs(env, s.org_id), [])) out.push(...Object.values("headers" in m ? m.headers : m.env));
  if (env.BRIDGE_SECRET_KEY) out.push(await bridgeSecret(env.BRIDGE_SECRET_KEY, s.id));
  if (boatKey) out.push(boatKey);
  if (env.BOAT_API_KEY) out.push(env.BOAT_API_KEY);
  return out;
}

/** Scrubs every string in a JSON value. */
export const scrubDeep = (v: unknown, scrub: (s: string) => string): unknown =>
  typeof v === "string"
    ? scrub(v)
    : Array.isArray(v)
      ? v.map((x) => scrubDeep(x, scrub))
      : v && typeof v === "object"
        ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, scrubDeep(x, scrub)]))
        : v;

const iso = (ms: number | undefined | null) => (ms ? new Date(ms).toISOString() : null);

// ---------------------------------------------------------------- Boat, read-only: core's inspect and commandLog (boat.ts), which
// pick a sandbox's fields one by one (its URLs, address, SSH endpoint and labels never leave).

const COMMAND_ID = /^cmd_[a-z0-9]{6,40}$/;
const run = <A>(e: Effect.Effect<A, unknown>) => Effect.runPromise(e as Effect.Effect<A, never>);
const message = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);

/** In development (DEV=1), BOAT_API_URL points these reads at a fake Boat (scripts/debug-ids-e2e.mjs), as src/cloud-credit does. */
const devBoat = (env: RuntimeEnv, base: typeof fetch = fetch): typeof fetch => {
  const to = env.DEV === "1" ? env.BOAT_API_URL?.replace(/\/$/, "") : undefined;
  if (!to) return base;
  return (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    return base(url.replace(DEFAULT_BASE_URL, to), init);
  };
};

/** Boat on the account that made the box (jobs.ts boatOptionsFor), and its key for scrubbing. */
async function boatCall(env: RuntimeEnv, s: Row): Promise<{ call: BoatCall; key: string }> {
  if (s.provider === "pi" || s.box_id?.startsWith("pi:")) throw new Error("this dork runs on Pi Durable in a Durable Object, not on Boat");
  if (s.box_provider === "mac") throw new Error("a local worker's box is on its starter's Mac, not on Boat");
  if (s.box_provider === "container" || isNerdBoxId(s.box_id)) throw new Error("this dork runs in a Cloudflare Container, not on Boat");
  const o = await boatOptionsFor(env, s.org_id, s.box_provider ?? undefined);
  return { call: makeBoatCall({ ...o, fetch: devBoat(env, o.fetch) }), key: o.apiKey };
}

async function boxView(env: RuntimeEnv, s: Row, call: BoatCall | null, refused: string | null) {
  if (s.provider === "pi" || s.box_id?.startsWith("pi:")) {
    try {
      const brain = await brainOf(env, s.id).inspect();
      return { boxId: s.box_id ?? `pi:${s.id}`, provider: "pi", brain };
    } catch (e) {
      return { boxId: s.box_id ?? `pi:${s.id}`, provider: "pi", error: message(e) };
    }
  }
  if (!s.box_id) return { note: "This chat has no sandbox now (never started, or its box was replaced or deleted)." };
  if (s.box_provider === "container" || isNerdBoxId(s.box_id)) {
    const info = await inspectNerdContainer(env, s.id);
    return { boxId: s.box_id, provider: "container", ...(info ? { container: info } : { error: "could not inspect container" }) };
  }
  if (!call) return { boxId: s.box_id, error: `could not reach Boat: ${refused}` };
  try {
    return { boxId: s.box_id, provider: s.box_provider ?? null, ...(await run(boatInspect(call, s.box_id))) };
  } catch (e) {
    return { boxId: s.box_id, error: message(e) };
  }
}

// ---------------------------------------------------------------- the agent's side (bridge op `debug`)

export async function debugOp(env: RuntimeEnv, caller: SessionRow, args: Record<string, unknown>): Promise<unknown> {
  const action = args.action;
  if (action !== "inspect" && action !== "logs" && action !== "transcript") throw new DebugError(400, "invalid", "action must be inspect, logs or transcript.");
  const s = await target(env, caller, args.debugId);
  // Workers Logs: which session read which (ids truncated), never what it read.
  if (s.id !== caller.id) console.log(JSON.stringify({ debug_read: action, by: caller.id.slice(0, 8), of: s.id.slice(0, 8), org: s.org_id.slice(0, 8) }));
  let boat: { call: BoatCall; key: string } | null = null;
  let refused: string | null = null;
  if (s.box_id && action !== "transcript") boat = await boatCall(env, s).catch((e) => ((refused = message(e)), null));
  const scrub = scrubberOf(await secretValues(env, s, boat?.key));
  const result = action === "inspect" ? await inspect(env, s, boat?.call ?? null, refused) : action === "logs" ? await logs(s, boat?.call ?? null, refused, args) : await transcript(env, s, args);
  return scrubDeep(result, scrub);
}

async function inspect(env: RuntimeEnv, s: Row, call: BoatCall | null, refused: string | null) {
  const [timers, jobs, outbox] = await Promise.all([
    env.DB.prepare("select name, due_at from runtime_timers where session_id = ? order by due_at").bind(s.id).all<{ name: string; due_at: number }>(),
    env.DB.prepare("select kind, gen, box_id, created_at, sent_at, done_at, error from runtime_jobs where session_id = ? order by created_at desc limit 20")
      .bind(s.id)
      .all<{ kind: string; gen: number; box_id: string | null; created_at: number; sent_at: number | null; done_at: number | null; error: string | null }>(),
    env.DB.prepare("select count(*) as n from runtime_command_outbox where session_id = ? and sent_at is null").bind(s.id).first<{ n: number }>(),
  ]);
  return {
    chat: {
      id: s.id,
      title: s.title,
      state: s.state,
      archived: !!s.archived,
      location: "cloud",
      provider: s.provider,
      mode: s.mode,
      model: s.agent_model ?? s.model ?? null,
      repo: s.repo || null,
      branch: s.branch || null,
      boxId: s.box_id ?? null,
      boxProvider: s.box_provider ?? null,
      buildId: s.build_id ?? null,
      lastError: s.last_error ?? null,
      createdAt: iso(s.created_at),
      lastActivityAt: iso(s.last_activity_at),
    },
    runtime: {
      bridgeConnectedAt: iso(s.bridge_connected_at),
      bridgeSeenAt: iso(s.bridge_seen_at),
      opGen: s.op_gen,
      queued: !!s.queued,
      queueHold: !!s.queue_hold,
      unsentCommands: outbox?.n ?? 0,
    },
    timers: timers.results.map((t) => ({ name: t.name, dueAt: iso(t.due_at) })),
    // The box jobs (create, resume, pause, replace, destroy) the Queue ran for it, newest first: what the transcript does not say.
    jobs: jobs.results.map((j) => ({
      kind: j.kind,
      gen: j.gen,
      boxId: j.box_id,
      createdAt: iso(j.created_at),
      sentAt: iso(j.sent_at),
      doneAt: iso(j.done_at),
      ...(j.error ? { error: j.error.slice(0, 300) } : {}),
    })),
    box: await boxView(env, s, call, refused),
  };
}

async function logs(s: Row, call: BoatCall | null, refused: string | null, args: Record<string, unknown>) {
  const commandId = typeof args.commandId === "string" ? args.commandId.trim() : "";
  if (!commandId) throw new DebugError(400, "invalid", "commandId is required: take one from debug_inspect's box.history (cmd_…).");
  if (!COMMAND_ID.test(commandId)) throw new DebugError(400, "invalid", "commandId must be a cmd_ id from debug_inspect's box.history.");
  const stream = args.stream === "stderr" ? "stderr" : "stdout";
  const offset = typeof args.offset === "number" && Number.isInteger(args.offset) && args.offset > 0 ? args.offset : 0;
  if (!s.box_id) throw new DebugError(404, "not_found", "This chat has no sandbox to read logs from.");
  if (!call) throw new DebugError(409, "not_configured", `Could not reach Boat: ${refused}`);
  const r = await run(commandLog(call, s.box_id, commandId, { stream, offset })).catch((e) => {
    throw new DebugError(502, "failed", message(e));
  });
  const all = r.data;
  const size = r.size;
  // Long output: the start of this page, and where to continue.
  const data = all.length > LOG_CHARS ? all.slice(0, LOG_CHARS) : all;
  const nextOffset = all.length > LOG_CHARS ? offset + new TextEncoder().encode(data).byteLength : r.nextOffset;
  return { commandId, stream, offset, nextOffset, size, done: r.done && nextOffset >= size, data };
}

async function transcript(env: RuntimeEnv, s: Row, args: Record<string, unknown>) {
  const limit = typeof args.limit === "number" && Number.isInteger(args.limit) ? Math.min(Math.max(args.limit, 1), MAX_TRANSCRIPT) : 20;
  const before = typeof args.beforeSeq === "number" && Number.isInteger(args.beforeSeq) ? args.beforeSeq : undefined;
  const page = await listEvents(env, s.org_id, s.id, { before, limit });
  const events = page.events
    .filter((e) => e.type !== "assistant_delta")
    .reverse()
    .map((e) => {
      const { seq, ts, dorkId: _, ...rest } = e as { seq: number; ts: number; dorkId: string };
      const body = JSON.stringify(rest);
      return { seq, at: iso(ts), event: body.length > EVENT_CHARS ? body.slice(0, EVENT_CHARS) + "…" : body };
    });
  return { chatId: s.id, title: s.title, events, ...(page.hasMore && events[0] ? { olderBeforeSeq: events[0].seq } : {}) };
}
