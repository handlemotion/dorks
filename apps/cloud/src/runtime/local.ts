// Local access for cloud sessions (handlemotion/dorks docs/local-access.md, "Cloud sessions"; apps/server services/local.ts on D1).
// The agent's local_run / local_read asks to run one command or read one text file on the computer of the person who started the
// session, for what only exists there (a CLI signed in to their accounts, a local service, a simulator, a file outside the repo).
//
// That computer is their Mac running Dorks, signed in to Dorks Cloud: the Worker reaches its server through the relay (src/relay.ts)
// as that person (an actor token for the Mac's org), on `/api/local-access/remote`, which the Mac admits from its own owner only. The
// Mac keeps its switches: Agents can ask Off refuses every request, and Always allow lets one run without asking. The rest lives
// here: the request, the starter's answer (Allow for this session sets runtime_sessions.local_allowed_at) and the result.
//
// The chat's card and its outcome are the same client events a Mac's dork writes (local_request, local_decision, local_result), sent
// as note commands (src/runtime/chatCards.ts) since only the bridge writes the transcript; the web app's card answers through
// POST /v1/orgs/:org/api/dorks/:id/local/:requestId (src/runtime/appRoutes.ts). Only the starter may answer: it is their computer.
//
// A `computer` request (local_computer) is one Cua Driver call on that Mac (apps/server services/computer.ts): its `command` is the
// tool name, a space, and its arguments as JSON. The Mac keeps one Cua connection per session (the `session` sent with it), and its
// screenshots come back on the wait that sees it finish; they are handed to the agent and never stored.
import { actorToken } from "../teams";
import { macRelay } from "../relay";
import { realtimeFromEnv } from "../realtime/index.ts";
import type { RuntimeEnv } from "./env";
import type { SessionRow } from "./lifecycle";
import { sessionCard } from "./chatCards";

export const REQUEST_TTL_MS = 10 * 60_000; // as on the Mac: an unanswered request expires
export const MAX_WAIT_MS = 8_000; // one wait; the bridge gives the backend 10 s per call
const MAX_REASON = 500;
const MAX_COMMAND = 4_000;
const MAX_PATH = 1_024;
const DEFAULT_TIMEOUT_S = 120;
const MAX_TIMEOUT_S = 600;
const PREVIEW_CHARS = 2_000; // what the transcript row shows
/** A run the Mac has not reported past its time limit plus this is given up (the Mac went away and did not come back). */
const LOST_AFTER_MS = 3 * 60_000;

/** The runtime_timers name that expires a request (src/runtime/timers.ts). */
export const LOCAL_EXPIRY_TIMER = "local_expiry:";

type Kind = "run" | "read" | "computer";
type Image = { data: string; mimeType: string };
const COMPUTER_TIMEOUT_S = 60;
const TOOL = /^[a-z][a-z0-9_]{0,63}$/;
type Status = "pending" | "running" | "denied" | "expired" | "done" | "failed";
type Row = {
  id: string;
  session_id: string;
  org_id: string;
  user_id: string;
  mac_id: string;
  kind: Kind;
  command: string | null;
  cwd: string | null;
  path: string | null;
  reason: string;
  timeout_s: number;
  status: Status;
  run_id: string | null;
  exit_code: number | null;
  output: string | null;
  truncated: number;
  error: string | null;
  created_at: number;
  expires_at: number;
  decided_at: number | null;
};

/** What the agent's tool gets back, as from a Mac's dork (apps/server LocalResultView). */
export type LocalResult = { requestId: string; kind: Kind; status: Status; exitCode?: number | null; output?: string; truncated?: boolean; error?: string; images?: Image[] };

/** The Mac's answer for a run (apps/server RemoteRunView). */
type MacRun = {
  status: "ask" | "running" | "done" | "failed";
  runId?: string;
  via?: "session" | "always";
  exitCode?: number | null;
  output?: string;
  truncated?: boolean;
  error?: string;
  images?: Image[];
};

export class LocalError extends Error {
  readonly code: "invalid" | "conflict" | "not_found" | "forbidden" | "failed";
  readonly status: number;
  constructor(code: LocalError["code"], message: string) {
    super(message);
    this.code = code;
    this.status = { invalid: 400, conflict: 409, not_found: 404, forbidden: 403, failed: 502 }[code];
  }
}

const row = (env: RuntimeEnv, id: string) => env.DB.prepare("select * from runtime_local_requests where id = ?").bind(id).first<Row>();

const text = (v: unknown, what: string, max: number, required: boolean) => {
  if (v === undefined || v === null || (typeof v === "string" && !v.trim())) {
    if (required) throw new LocalError("invalid", `${what} is required.`);
    return undefined;
  }
  if (typeof v !== "string") throw new LocalError("invalid", `${what} must be a string.`);
  if (v.length > max) throw new LocalError("invalid", `${what} is longer than ${max} characters.`);
  if (v.includes("\0")) throw new LocalError("invalid", `${what} contains a NUL character.`);
  return v.trim();
};

async function publish(env: RuntimeEnv, r: { org_id: string; session_id: string }) {
  try {
    await realtimeFromEnv(env)?.publishFeed(r.org_id, { t: "dork", dorkId: r.session_id });
  } catch (e) {
    console.error("local: feed publish failed", e instanceof Error ? e.message : e);
  }
}

/** One card per request and event type: sending it again (a retry, two waits settling at once) is the same note command. */
const card = (env: RuntimeEnv, r: Pick<Row, "id" | "session_id">, events: Array<Record<string, unknown> & { type: string }>) =>
  sessionCard(env, r.session_id, events, `local|${r.id}|${events.map((e) => e.type).join("+")}`);

// ---------------------------------------------------------------- the computer

/** The starter's Macs (never a hosted server), most recently seen first; the first that is connected now. */
export async function connectedMac(env: RuntimeEnv, userId: string): Promise<string | null> {
  const { results } = await env.DB.prepare("select id from macs where user_id = ? and kind = 'mac' and revoked_at is null order by coalesce(last_seen_at, 0) desc limit 5")
    .bind(userId)
    .all<{ id: string }>();
  for (const m of results) if (await macRelay(env, m.id).online()) return m.id;
  return null;
}

const NOT_CONNECTED =
  "The person who started this session has no computer connected to Dorks right now. Ask them in your reply to open Dorks on their Mac (signed in to Dorks Cloud) and say when, or to run it themselves.";

/**
 * One request to the Mac's server as the person who paired it, through its relay: its status and JSON body, or "offline" when the
 * relay itself answered that the Mac is not there (503: not connected; 504: no answer in time) or the Mac has no owner to act as.
 * The Mac checks the actor token against the cloud's keys and admits only its own owner on the paths the cloud may use. Also the
 * transport of the Mac's session boxes (src/runtime/macBox.ts).
 */
export async function macRequest(env: RuntimeEnv, macId: string, method: "GET" | "POST" | "DELETE", path: string, body?: object): Promise<{ ok: boolean; status: number; json: unknown } | "offline"> {
  const mac = await env.DB.prepare('select m.org_id, u.id as user_id, u.name, u.email from macs m join "user" u on u.id = m.user_id where m.id = ? and m.revoked_at is null')
    .bind(macId)
    .first<{ org_id: string | null; user_id: string; name: string; email: string }>();
  if (!mac?.org_id) return "offline";
  const actor = await actorToken(env, { id: mac.user_id, name: mac.name, email: mac.email }, mac.org_id);
  if (!actor) return "offline";
  const res = await macRelay(env, macId).fetch("https://relay/relay", {
    method,
    headers: { "x-relay-path": path, "x-dorks-actor": actor.token, "content-type": "application/json", accept: "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 503 || res.status === 504) return "offline";
  return { ok: res.ok, status: res.status, json: await res.json().catch(() => null) };
}

/**
 * One request to the Mac's server as the person who paired it, through its relay. The Mac checks the actor token against the cloud's
 * keys and admits only its own owner on these paths. Fails with the Mac's own message (Agents can ask Off, a bad path), or says the Mac
 * is not reachable.
 */
async function callMac(env: RuntimeEnv, macId: string, method: "GET" | "POST", path: string, body?: object): Promise<MacRun> {
  const res = await macRequest(env, macId, method, path, body);
  if (res === "offline") throw new LocalError("failed", NOT_CONNECTED);
  const json = res.json as (MacRun & { error?: { code?: string; message?: string } }) | null;
  if (res.ok && json) return json;
  const message = json?.error?.message ?? `The computer answered ${res.status}.`;
  const code = json?.error?.code;
  // A Dorks from before cloud sessions could use it: its relay knows no such path.
  if (code === "forbidden" && message === "Not available from here")
    throw new LocalError("failed", "The Dorks app on the session starter's Mac is too old to let cloud sessions use it. Ask them in your reply to update Dorks, or to run it themselves.");
  if (code === "forbidden" || code === "not_found" || code === "invalid" || code === "conflict") throw new LocalError(code, message);
  throw new LocalError("failed", message);
}

const askBody = (r: Row) => ({
  kind: r.kind,
  session: r.session_id,
  reason: r.reason,
  timeoutSeconds: r.timeout_s,
  ...(r.command !== null ? { command: r.command } : {}),
  ...(r.cwd !== null ? { cwd: r.cwd } : {}),
  ...(r.path !== null ? { path: r.path } : {}),
});

// ---------------------------------------------------------------- settling

/** A pending request past its time is expired, settled on read. */
async function current(env: RuntimeEnv, r: Row | null): Promise<Row | null> {
  if (r && r.status === "pending" && r.expires_at <= Date.now()) {
    await settle(env, r, "expired", "The owner did not answer in time.");
    return { ...r, status: "expired", error: "The owner did not answer in time." };
  }
  return r;
}

async function settle(env: RuntimeEnv, r: Row, status: "denied" | "expired", error: string, by: string | null = null) {
  const { meta } = await env.DB.prepare("update runtime_local_requests set status = ?, error = ?, decided_at = ?, decided_by = ? where id = ? and status = 'pending'")
    .bind(status, error, Date.now(), by, r.id)
    .run();
  if (!meta.changes) return false;
  await env.DB.prepare("delete from runtime_timers where session_id = ? and name = ?")
    .bind(r.session_id, LOCAL_EXPIRY_TIMER + r.id)
    .run();
  await card(env, r, [{ type: "local_decision", requestId: r.id, decision: status }]);
  await publish(env, r);
  return true;
}

/** A running request ends: its result is stored and its line goes into the chat. Once, whoever gets there first. */
async function finish(env: RuntimeEnv, r: Row, o: { ok: boolean; exitCode?: number | null; output?: string; truncated?: boolean; error?: string }): Promise<Row> {
  const now = Date.now();
  const status: Status = o.ok ? "done" : "failed";
  const { meta } = await env.DB.prepare("update runtime_local_requests set status = ?, exit_code = ?, output = ?, truncated = ?, error = ?, finished_at = ? where id = ? and status = 'running'")
    .bind(status, o.exitCode ?? null, o.output ?? null, o.truncated ? 1 : 0, o.error ?? null, now, r.id)
    .run();
  if (meta.changes) {
    const shown = o.error ?? o.output ?? "";
    const preview = shown.length > PREVIEW_CHARS ? "…" + shown.slice(-PREVIEW_CHARS) : shown;
    await card(env, r, [
      {
        type: "local_result",
        requestId: r.id,
        ok: o.ok,
        ...(r.kind === "run" ? { exitCode: o.exitCode ?? null } : {}),
        preview,
        ...(o.truncated || shown.length > PREVIEW_CHARS ? { truncated: true } : {}),
      },
    ]);
    await publish(env, r);
  }
  return (await row(env, r.id)) ?? r;
}

const failure = (e: unknown) => (e instanceof Error ? e.message.slice(0, 300) : "failed");

const resultOf = (r: Row): LocalResult => ({
  requestId: r.id,
  kind: r.kind,
  status: r.status,
  ...(r.status === "done" || r.status === "failed" ? { exitCode: r.exit_code } : {}),
  ...(r.output !== null ? { output: r.output, truncated: !!r.truncated } : {}),
  ...(r.error ? { error: r.error } : {}),
});

/** The request's expiry timer fired: it expires (and its card says so) if nobody answered it. */
export async function expireLocal(env: RuntimeEnv, requestId: string) {
  await current(env, await row(env, requestId));
}

// ---------------------------------------------------------------- the bridge (rpc local)

/**
 * The agent asks. Refused at once when the starter has no computer connected, its Agents can ask switch is Off, or another request
 * of this session is still waiting. A session the starter already allowed (or a Mac with Always allow) runs it right away; otherwise
 * the chat shows the card and the request waits for their answer.
 */
export async function requestLocal(env: RuntimeEnv, s: SessionRow, args: Record<string, unknown>): Promise<LocalResult> {
  const kind = args.kind;
  if (kind !== "run" && kind !== "read" && kind !== "computer") throw new LocalError("invalid", "kind must be run, read or computer.");
  const reason = kind === "computer" ? (text(args.reason, "reason", MAX_REASON, false) ?? "Use apps on your computer in the background") : text(args.reason, "reason", MAX_REASON, true)!;
  const command = kind === "run" ? text(args.command, "command", MAX_COMMAND, true)! : kind === "computer" ? computerCommand(args.tool, args.args) : null;
  const cwd = kind === "run" ? (text(args.cwd, "cwd", MAX_PATH, false) ?? "~") : null;
  const path = kind === "read" ? text(args.path, "path", MAX_PATH, true)! : null;
  let timeoutS = kind === "computer" ? COMPUTER_TIMEOUT_S : DEFAULT_TIMEOUT_S;
  if (args.timeoutSeconds !== undefined) {
    const t = args.timeoutSeconds;
    if (typeof t !== "number" || !Number.isInteger(t) || t < 1 || t > MAX_TIMEOUT_S) throw new LocalError("invalid", `timeoutSeconds must be an integer from 1 to ${MAX_TIMEOUT_S}.`);
    timeoutS = t;
  }
  const sess = await env.DB.prepare("select created_by, local_allowed_at from runtime_sessions where id = ?").bind(s.id).first<{ created_by: string | null; local_allowed_at: number | null }>();
  if (!sess?.created_by) throw new LocalError("forbidden", NOT_CONNECTED);
  const waiting = await current(env, await env.DB.prepare("select * from runtime_local_requests where session_id = ? and status = 'pending' limit 1").bind(s.id).first<Row>());
  if (waiting?.status === "pending") throw new LocalError("conflict", `Your earlier request (${waiting.id}) is still waiting for the owner. Wait for it with local_wait before asking again.`);
  const macId = await connectedMac(env, sess.created_by);
  if (!macId) throw new LocalError("failed", NOT_CONNECTED);

  const now = Date.now();
  const r: Row = {
    id: crypto.randomUUID(),
    session_id: s.id,
    org_id: s.org_id,
    user_id: sess.created_by,
    mac_id: macId,
    kind,
    command,
    cwd,
    path,
    reason,
    timeout_s: timeoutS,
    status: "pending",
    run_id: null,
    exit_code: null,
    output: null,
    truncated: 0,
    error: null,
    created_at: now,
    expires_at: now + REQUEST_TTL_MS,
    decided_at: null,
  };
  // The Mac checks the request (paths, its switch) and runs it if this session or the Mac already allows it; else it says to ask.
  const run = await callMac(env, macId, "POST", "/api/local-access/remote", { ...askBody(r), allowed: sess.local_allowed_at !== null });
  const started = run.status !== "ask" && !!run.runId;
  await env.DB.prepare(
    "insert into runtime_local_requests (id, session_id, org_id, user_id, mac_id, kind, command, cwd, path, reason, timeout_s, status, run_id, created_at, expires_at, decided_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(r.id, r.session_id, r.org_id, r.user_id, r.mac_id, kind, command, cwd, path, reason, timeoutS, started ? "running" : "pending", run.runId ?? null, now, r.expires_at, started ? now : null)
    .run();
  const request = { type: "local_request", requestId: r.id, kind, ...(command !== null ? { command } : {}), ...(cwd !== null ? { cwd } : {}), ...(path !== null ? { path } : {}), reason };
  if (started) {
    await card(env, r, [request, { type: "local_decision", requestId: r.id, decision: "allowed", via: "standing" }]);
  } else {
    await card(env, r, [request]);
    await env.DB.prepare("insert into runtime_timers (session_id, name, due_at) values (?, ?, ?) on conflict do update set due_at = excluded.due_at")
      .bind(s.id, LOCAL_EXPIRY_TIMER + r.id, r.expires_at)
      .run();
  }
  await publish(env, r);
  return { requestId: r.id, kind, status: started ? "running" : "pending" };
}

/** A Cua Driver call as the Mac takes it: the tool name, then its arguments as JSON when there are any. */
function computerCommand(tool: unknown, args: unknown): string {
  if (typeof tool !== "string" || !TOOL.test(tool)) throw new LocalError("invalid", "tool must be a Cua Driver tool name, e.g. get_window_state.");
  if (args !== undefined && (typeof args !== "object" || args === null || Array.isArray(args))) throw new LocalError("invalid", "args must be an object.");
  const command = args && Object.keys(args).length ? `${tool} ${JSON.stringify(args)}` : tool;
  if (command.length > MAX_COMMAND) throw new LocalError("invalid", `The call is longer than ${MAX_COMMAND} characters.`);
  return command;
}

/** Asks the Mac how a running request is doing, for up to `waitMs`; stores and announces the result once it ends. */
async function pollMac(env: RuntimeEnv, r: Row, waitMs: number, images?: (i: Image[]) => void): Promise<Row> {
  // Just allowed: decideLocal is still handing it to the Mac (its failure finishes the request itself).
  if (!r.run_id) return Date.now() - (r.decided_at ?? r.created_at) > 60_000 ? finish(env, r, { ok: false, error: "The computer never started this." }) : r;
  let run: MacRun;
  try {
    run = await callMac(env, r.mac_id, "GET", `/api/local-access/remote/${encodeURIComponent(r.run_id)}?waitMs=${Math.round(waitMs)}`);
  } catch (e) {
    // The Mac lost it (a restart) or refused: that is the end. Unreachable for a moment: still running, until well past its limit.
    if (e instanceof LocalError && (e.code === "not_found" || e.code === "forbidden")) return finish(env, r, { ok: false, error: e.message });
    if (Date.now() > (r.decided_at ?? r.created_at) + r.timeout_s * 1000 + LOST_AFTER_MS)
      return finish(env, r, { ok: false, error: "Dorks lost touch with the owner's computer while this ran; it may or may not have finished." });
    return r;
  }
  if (run.status === "running") return r;
  if (run.images?.length) images?.(run.images);
  return finish(env, r, { ok: run.status === "done", exitCode: run.exitCode, output: run.output, truncated: run.truncated, error: run.error });
}

/** The agent waits for the answer and the result: returns once the request is settled, or after waitMs (at most 8 s) as it stands. */
export async function waitLocal(env: RuntimeEnv, s: SessionRow, requestId: unknown, waitMs: unknown, sleep = (ms: number) => new Promise((res) => setTimeout(res, ms))): Promise<LocalResult> {
  if (typeof requestId !== "string") throw new LocalError("invalid", "requestId is required.");
  const budget = typeof waitMs === "number" && Number.isFinite(waitMs) ? Math.min(Math.max(waitMs, 0), MAX_WAIT_MS) : MAX_WAIT_MS;
  const deadline = Date.now() + budget;
  let images: Image[] | undefined;
  for (;;) {
    let r = await current(env, await row(env, requestId));
    if (!r || r.session_id !== s.id) throw new LocalError("not_found", "There is no such request for this session.");
    if (r.status === "running") r = await pollMac(env, r, Math.max(0, deadline - Date.now() - 1_500), (i) => (images = i));
    if (r.status !== "pending" || Date.now() >= deadline) return { ...resultOf(r), ...(images ? { images } : {}) };
    await sleep(500);
  }
}

/** rpc local: request or wait. */
export function localOp(env: RuntimeEnv, s: SessionRow, args: Record<string, unknown>) {
  if (args.action === "request") return requestLocal(env, s, args);
  if (args.action === "wait") return waitLocal(env, s, args.requestId, args.waitMs);
  throw new LocalError("invalid", "unknown local action");
}

// ---------------------------------------------------------------- the starter (the session API)

/**
 * The starter answers the card: `deny`, `session` (it and every later request of this session run without asking) or `always`
 * (also turns on Always allow on their Mac, as answering it in a Mac's own chat does). Only the starter: it is their computer.
 */
export async function decideLocal(env: RuntimeEnv, s: SessionRow, requestId: string, decision: unknown, userId: string) {
  if (decision !== "deny" && decision !== "session" && decision !== "always") throw new LocalError("invalid", "decision must be deny, session or always");
  const r = await current(env, await row(env, requestId));
  if (!r || r.session_id !== s.id) throw new LocalError("not_found", "This request no longer exists.");
  if (r.user_id !== userId) throw new LocalError("forbidden", "Only who started this session can let it use their computer.");
  if (r.status === "expired") throw new LocalError("conflict", "This request expired.");
  if (r.status !== "pending") throw new LocalError("conflict", "This request was already answered.");
  if (decision === "deny") {
    if (!(await settle(env, r, "denied", "The owner declined.", userId))) throw new LocalError("conflict", "This request was already answered.");
    return {};
  }
  const now = Date.now();
  const { meta } = await env.DB.prepare("update runtime_local_requests set status = 'running', decided_at = ?, decided_by = ? where id = ? and status = 'pending' and expires_at > ?")
    .bind(now, userId, r.id, now)
    .run();
  if (meta.changes !== 1) throw new LocalError("conflict", "This request was already answered or expired.");
  await env.DB.batch([
    env.DB.prepare("delete from runtime_timers where session_id = ? and name = ?").bind(r.session_id, LOCAL_EXPIRY_TIMER + r.id),
    env.DB.prepare("update runtime_sessions set local_allowed_at = ? where id = ? and local_allowed_at is null").bind(now, s.id),
  ]);
  const running: Row = { ...r, status: "running", decided_at: now };
  await card(env, r, [{ type: "local_decision", requestId: r.id, decision: "allowed", via: decision }]);
  try {
    const run = await callMac(env, r.mac_id, "POST", "/api/local-access/remote", { ...askBody(r), allowed: true, always: decision === "always" });
    if (!run.runId) throw new LocalError("failed", "The computer did not start it.");
    await env.DB.prepare("update runtime_local_requests set run_id = ? where id = ?").bind(run.runId, r.id).run();
  } catch (e) {
    // Allowed, but the computer could not take it (offline, its switch Off): the result says so, and the agent hears it on its wait.
    await finish(env, running, { ok: false, error: failure(e) });
  }
  await publish(env, r);
  return {};
}

/** A deleted session's requests (the destroy job). */
export async function deleteSessionLocal(env: RuntimeEnv, sessionId: string) {
  await env.DB.prepare("delete from runtime_local_requests where session_id = ?").bind(sessionId).run();
}
