// Secure inputs for cloud sessions (handlemotion/dorks docs/secure-inputs.md; apps/server services/inputs.ts on D1). The agent asks
// for values it must use but should never read (a login, an API key, a one-time code). The chat shows a card; the session's
// starter or an org owner/admin types the values; they are sealed under the org's key and handed only to that session's bridge
// (rpc input values). The agent only ever holds a reference to a value (secretRef in @dorks/shared), which the bridge swaps in
// right before a tool runs.
//
// In cloud only the bridge writes the transcript, so the card and its outcome are client events the bridge appends as note records:
// input_request with the request (the Worker returns it as `event`), input_response as soon as the request is answered, dismissed
// or expires (a note command the Worker sends, src/runtime/chatCards.ts, so the chat shows it before the agent's next wait). A
// wait returns the input_response as `event` only when that note could not be sent (noted_at null), so it is written once.
// A request's expiry is a timer (input_expiry:<id>, the minute cron), and is also checked on every read.
import { inputField, inputSaveChoice, parseHosts, MAX_INPUT_FIELDS, MAX_INPUT_VALUE, MODEL_CREDENTIAL_CUSTODY, secretRef, vaultFromInput, type InputField, type InputLink } from "@dorks/shared";
import { realtimeFromEnv } from "../realtime/index.ts";
import { can, workspaceRole } from "../teams";
import type { RuntimeEnv } from "./env";
import type { SessionRow } from "./lifecycle";
import { openForOrg, sealForOrg } from "./secrets";
import { custodyAnswered } from "../prodlike/setup";
import { sessionCard } from "./chatCards";
import { saveInputToVault } from "./vault";
import { modelCredentialAnswered } from "./modelCredentials";
import { CLAUDE_SIGN_IN_CUSTODY, claudeTokenAnswered } from "./claudeSignIn";
import { sitesOf } from "./secretSites";

export const REQUEST_TTL_MS = 30 * 60_000;
export const MAX_WAIT_MS = 8_000;
const MAX_TITLE = 80;
const MAX_DESCRIPTION = 500;

type Status = "pending" | "provided" | "dismissed" | "expired";
type Row = {
  id: string;
  session_id: string;
  org_id: string;
  title: string;
  description: string | null;
  fields: string;
  status: Status;
  expires_at: number;
  custody?: string | null;
  /** A platform-custody request's target (twin_url: the build the URL is for). */
  custody_ref?: string | null;
  noted_at?: number | null;
  /** A pi dork's request: the hosts (JSON) its values may be sent to, shown on the card. */
  hosts?: string | null;
};

/**
 * Who can use a value without reading it: Claude Code (its hooks fill references in), Codex and OpenCode (the bridge's secret_run,
 * and their tool output scrubbed) and a pi dork (its brain's secret_fetch, only to the hosts on the card).
 */
const INPUT_AGENTS = new Set(["claude", "codex", "opencode", "pi"]);

/** The runtime_timers name that expires a request (src/runtime/timers.ts). */
export const INPUT_EXPIRY_TIMER = "input_expiry:";

/** An AppError for the bridge or the UI API: code, HTTP status, message. */
export class InputError extends Error {
  readonly code: "invalid" | "conflict" | "not_found" | "forbidden";
  readonly status: number;
  constructor(code: InputError["code"], message: string) {
    super(message);
    this.code = code;
    this.status = { invalid: 400, conflict: 409, not_found: 404, forbidden: 403 }[code];
  }
}

const purpose = (orgId: string, sessionId: string, name: string) => "input|" + orgId + "|" + sessionId + "|" + name;
const fieldsOf = (r: Row) => JSON.parse(r.fields) as InputField[];

/** Seals a value as one of the session's secure inputs under `name`: how an allowed vault item reaches the bridge (src/runtime/vault.ts). */
export const sealInput = (env: RuntimeEnv, orgId: string, sessionId: string, name: string, value: string) => sealForOrg(env, orgId, value, purpose(orgId, sessionId, name));
const row = (env: RuntimeEnv, id: string) => env.DB.prepare("select * from runtime_input_requests where id = ?").bind(id).first<Row>();

/** A pending request past its time is expired, settled on read. */
async function current(env: RuntimeEnv, r: Row | null): Promise<Row | null> {
  if (r && r.status === "pending" && r.expires_at <= Date.now()) {
    await settle(env, r, "expired", null);
    return { ...r, status: "expired" };
  }
  return r;
}

async function settle(env: RuntimeEnv, r: Row, status: Exclude<Status, "pending">, by: string | null) {
  const now = Date.now();
  const { meta } = await env.DB.prepare("update runtime_input_requests set status = ?, decided_at = ?, decided_by = ?, noted_at = ? where id = ? and status = 'pending'")
    .bind(status, now, by, now, r.id)
    .run();
  if (meta.changes) {
    await noteOutcome(env, r, status);
    await publish(env, r);
  }
  return meta.changes === 1;
}

/** The outcome's input_response for the transcript, at once, through the bridge (once: the card's id is the request's and type's). */
export const responseEvent = (requestId: string, status: Exclude<Status, "pending">, names?: string[]) => ({ type: "input_response", requestId, status, ...(names ? { names } : {}) });

/**
 * Writes the settled request's input_response to the transcript now (a note command). The settling update already set noted_at,
 * so a concurrent wait leaves the event to this; when the note cannot be sent, noted_at is cleared and the next wait returns it.
 */
async function noteOutcome(env: RuntimeEnv, r: Pick<Row, "id" | "session_id">, status: Exclude<Status, "pending">, names?: string[]) {
  if (await sessionCard(env, r.session_id, [responseEvent(r.id, status, names)], `input|${r.id}|input_response`)) return;
  await env.DB.prepare("update runtime_input_requests set noted_at = null where id = ?").bind(r.id).run();
}

/** Arms the request's expiry: the minute cron fires it (src/runtime/timers.ts), so an unanswered card ends on time. */
const armExpiry = (env: RuntimeEnv, sessionId: string, requestId: string, expiresAt: number) =>
  env.DB.prepare("insert into runtime_timers (session_id, name, due_at) values (?, ?, ?) on conflict do update set due_at = excluded.due_at")
    .bind(sessionId, INPUT_EXPIRY_TIMER + requestId, expiresAt)
    .run();

/** The expiry timer fired: the request expires (and its card says so) if nobody answered it. */
export async function expireInput(env: RuntimeEnv, requestId: string) {
  await current(env, await row(env, requestId));
}

async function publish(env: RuntimeEnv, r: { org_id: string; session_id: string }) {
  try {
    await realtimeFromEnv(env)?.publishFeed(r.org_id, { t: "dork", dorkId: r.session_id });
  } catch (e) {
    console.error("inputs: feed publish failed", e instanceof Error ? e.message : e);
  }
}

const text = (v: unknown, what: string, max: number, required: boolean) => {
  if (v === undefined || v === null || (typeof v === "string" && !v.trim())) {
    if (required) throw new InputError("invalid", what + " is required.");
    return undefined;
  }
  if (typeof v !== "string") throw new InputError("invalid", what + " must be a string.");
  if (v.length > max) throw new InputError("invalid", what + " is longer than " + max + " characters.");
  return v.trim();
};

function parseFields(v: unknown): InputField[] {
  if (!Array.isArray(v) || !v.length) throw new InputError("invalid", "fields must list at least one field.");
  if (v.length > MAX_INPUT_FIELDS) throw new InputError("invalid", "At most " + MAX_INPUT_FIELDS + " fields in one request.");
  const fields = v.map((f, i) => {
    const p = inputField.safeParse(f);
    if (!p.success)
      throw new InputError(
        "invalid",
        "fields[" + i + "] needs a name (a letter, then letters, digits or _), a label and a kind (text, email, secret or otp); a description is at most 200 characters and a url is https.",
      );
    return p.data;
  });
  if (new Set(fields.map((f) => f.name)).size !== fields.length) throw new InputError("invalid", "Field names must be unique.");
  return fields;
}

export type InputResult = { requestId: string; status: Status; names?: string[]; refs?: string[]; event?: Record<string, unknown> };

/**
 * A request the platform makes itself, in platform custody (`custody`, e.g. twin_url: src/prodlike/setup.ts): the same card and the
 * same people answer it, but its values are never written to runtime_input_values, so the bridge's `values` action, and the agent,
 * can never have them. answerInput hands them to their owner (custodyAnswered) instead.
 */
export async function requestPlatformInput(
  env: RuntimeEnv,
  s: SessionRow,
  custody: string,
  args: { title: string; description?: string; fields: unknown; link?: InputLink },
  ref: string | null = null,
) {
  const fields = parseFields(args.fields);
  const id = crypto.randomUUID();
  const now = Date.now();
  // A day, not 30 minutes: the owner answers this one when they get to it, not while an agent waits.
  await env.DB.prepare(
    "insert into runtime_input_requests (id, session_id, org_id, title, description, fields, status, created_at, expires_at, custody, custody_ref) values (?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?)",
  )
    .bind(id, s.id, s.org_id, args.title.slice(0, MAX_TITLE), args.description?.slice(0, MAX_DESCRIPTION) ?? null, JSON.stringify(fields), now, now + 24 * 3600_000, custody, ref)
    .run();
  await armExpiry(env, s.id, id, now + 24 * 3600_000);
  await publish(env, { org_id: s.org_id, session_id: s.id });
  return {
    requestId: id,
    event: {
      type: "input_request",
      requestId: id,
      title: args.title,
      ...(args.description ? { description: args.description } : {}),
      fields,
      ...(args.link ? { link: args.link } : {}),
      platform: true,
    },
  };
}

/** A platform-custody request answered outside its form (the model connect card's OpenRouter sign-in): provided, and the card says so. */
export async function settlePlatformInput(env: RuntimeEnv, requestId: string, by: string) {
  const r = await row(env, requestId);
  if (!r?.custody || r.status !== "pending") return false;
  const now = Date.now();
  const { meta } = await env.DB.prepare("update runtime_input_requests set status = 'provided', decided_at = ?, decided_by = ?, noted_at = ? where id = ? and status = 'pending'")
    .bind(now, by, now, requestId)
    .run();
  if (!meta.changes) return false;
  await noteOutcome(env, r, "provided", []);
  await publish(env, r);
  return true;
}

// ---------------------------------------------------------------- the bridge (rpc input)

/** The agent asks. One pending request per session. A pi dork names the hosts the values may go to (`hosts`); the card shows them. */
export async function requestInput(env: RuntimeEnv, s: SessionRow & { provider?: string }, args: Record<string, unknown>): Promise<InputResult> {
  const title = text(args.title, "title", MAX_TITLE, true)!;
  const description = text(args.description, "description", MAX_DESCRIPTION, false);
  const fields = parseFields(args.fields);
  if (!INPUT_AGENTS.has(s.provider ?? "claude")) throw new InputError("invalid", "Secure inputs need Claude Code, Codex, OpenCode or a dork: only they can use a value without showing it.");
  let hosts: string[] | null = null;
  if (s.provider === "pi") {
    try {
      hosts = sitesOf(parseHosts(args.hosts));
    } catch (e) {
      throw new InputError("invalid", (e as Error).message);
    }
    if (!hosts.length) throw new InputError("invalid", 'Name the hosts these values go to in hosts, e.g. ["api.example.com"]: they may be sent nowhere else.');
  }
  const waiting = await current(env, await env.DB.prepare("select * from runtime_input_requests where session_id = ? and status = 'pending' limit 1").bind(s.id).first<Row>());
  if (waiting?.status === "pending") throw new InputError("conflict", "Your earlier request (" + waiting.id + ") is still waiting for the owner. Wait for it with input_wait before asking again.");
  const id = crypto.randomUUID();
  const now = Date.now();
  await env.DB.prepare("insert into runtime_input_requests (id, session_id, org_id, title, description, fields, status, created_at, expires_at, hosts) values (?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)")
    .bind(id, s.id, s.org_id, title, description ?? null, JSON.stringify(fields), now, now + REQUEST_TTL_MS, hosts ? JSON.stringify(hosts) : null)
    .run();
  await armExpiry(env, s.id, id, now + REQUEST_TTL_MS);
  await publish(env, { org_id: s.org_id, session_id: s.id });
  return { requestId: id, status: "pending", event: { type: "input_request", requestId: id, title, ...(description ? { description } : {}), fields, ...(hosts ? { hosts } : {}) } };
}

async function resultOf(env: RuntimeEnv, r: Row): Promise<InputResult> {
  if (r.status === "pending") return { requestId: r.id, status: r.status };
  let names: string[] | undefined;
  if (r.status === "provided") {
    const { results } = await env.DB.prepare("select name from runtime_input_values where session_id = ? and request_id = ? order by name").bind(r.session_id, r.id).all<{ name: string }>();
    names = results.map((v) => v.name);
  }
  return {
    requestId: r.id,
    status: r.status,
    ...(names ? { names, refs: names.map(secretRef) } : {}),
    // Already in the transcript through the Worker's note (noteOutcome): the bridge must not write it again.
    ...(r.noted_at ? {} : { event: responseEvent(r.id, r.status, names) }),
  };
}

/** The agent waits for the answer: returns once it is settled, or after waitMs (at most 8 s) with pending. */
export async function waitInput(env: RuntimeEnv, s: SessionRow, requestId: unknown, waitMs: unknown, sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))): Promise<InputResult> {
  if (typeof requestId !== "string") throw new InputError("invalid", "requestId is required.");
  const budget = typeof waitMs === "number" && Number.isFinite(waitMs) ? Math.min(Math.max(waitMs, 0), MAX_WAIT_MS) : MAX_WAIT_MS;
  const deadline = Date.now() + budget;
  for (;;) {
    const r = await current(env, await row(env, requestId));
    if (!r || r.session_id !== s.id) throw new InputError("not_found", "There is no such request for this worker.");
    if (r.status !== "pending" || Date.now() >= deadline) return resultOf(env, r);
    await sleep(500);
  }
}

/**
 * Every value the session holds, opened, for its bridge (or a pi dork's brain) only. Never for a UI response. `hosts`: for each value
 * that may go only to some hosts (a pi dork's), those hosts.
 */
export async function inputValues(env: RuntimeEnv, s: SessionRow): Promise<{ values: Record<string, string>; hosts: Record<string, string[]> }> {
  const { results } = await env.DB.prepare("select name, value_enc, hosts from runtime_input_values where session_id = ?").bind(s.id).all<{ name: string; value_enc: string; hosts: string | null }>();
  const values: Record<string, string> = {};
  const hosts: Record<string, string[]> = {};
  for (const v of results) {
    values[v.name] = await openForOrg(env, s.org_id, v.value_enc, purpose(s.org_id, s.id, v.name));
    if (v.hosts !== null) hosts[v.name] = JSON.parse(v.hosts) as string[];
  }
  return { values, hosts };
}

/** rpc input: request, wait or values. */
export function inputOp(env: RuntimeEnv, s: SessionRow, args: Record<string, unknown>) {
  if (args.action === "request") return requestInput(env, s, args);
  if (args.action === "wait") return waitInput(env, s, args.requestId, args.waitMs);
  if (args.action === "values") return inputValues(env, s);
  throw new InputError("invalid", "unknown input action");
}

// ---------------------------------------------------------------- the people (the session API, #32)

/** Who may answer: the member who started the session, or an owner/admin of its org. Not every member: the values are secrets. */
export async function canAnswerInput(env: RuntimeEnv, s: SessionRow & { created_by?: string | null }, userId: string) {
  if (s.created_by && s.created_by === userId) return true;
  return can(await workspaceRole(env, s.org_id, userId), { server: ["manage"] });
}

/** The session's requests still waiting, for its card (never values). */
export async function pendingInputs(env: RuntimeEnv, sessionId: string) {
  const { results } = await env.DB.prepare("select * from runtime_input_requests where session_id = ? and status = 'pending' order by created_at").bind(sessionId).all<Row>();
  const out = [];
  for (const r of results) {
    const c = await current(env, r);
    if (c?.status === "pending")
      out.push({
        requestId: c.id,
        title: c.title,
        ...(c.description ? { description: c.description } : {}),
        fields: fieldsOf(c),
        ...(c.hosts ? { hosts: JSON.parse(c.hosts) as string[] } : {}),
        status: c.status,
        expiresAt: c.expires_at,
      });
  }
  return out;
}

function checkValues(fields: InputField[], raw: unknown) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new InputError("invalid", "values must be an object of field name to value.");
  const given = raw as Record<string, unknown>;
  for (const k of Object.keys(given)) if (!fields.some((f) => f.name === k)) throw new InputError("invalid", k + " is not a field of this request.");
  const out = new Map<string, string>();
  for (const f of fields) {
    const v = given[f.name];
    if (v !== undefined && typeof v !== "string") throw new InputError("invalid", f.label + " must be text.");
    // A secret is kept exactly as typed (a password may start or end with a space); the rest lose stray whitespace.
    const value = typeof v === "string" ? (f.kind === "secret" ? v : v.trim()) : "";
    if (value.length > MAX_INPUT_VALUE) throw new InputError("invalid", f.label + " is too long.");
    if (!value) {
      if (!f.optional) throw new InputError("invalid", f.label + " is required.");
      continue;
    }
    out.set(f.name, value);
  }
  return out;
}

/** The answer: {values, save?} or {dismiss: true}. `save` keeps the values in the answerer's or the org's vault too. The caller has checked canAnswerInput. */
export async function answerInput(env: RuntimeEnv, s: SessionRow, requestId: string, body: { values?: unknown; dismiss?: unknown; save?: unknown }, userId: string) {
  const r = await current(env, await row(env, requestId));
  if (!r || r.session_id !== s.id) throw new InputError("not_found", "This request no longer exists.");
  if (r.status === "expired") throw new InputError("conflict", "This request expired.");
  if (r.status !== "pending") throw new InputError("conflict", "This request was already answered.");
  if (body.dismiss === true) {
    if (!(await settle(env, r, "dismissed", userId))) throw new InputError("conflict", "This request was already answered.");
    return { status: "dismissed" as const };
  }
  const values = checkValues(fieldsOf(r), body.values);
  if (r.custody) {
    // Platform custody: settle it, then hand the values to the platform. Nothing is stored for the bridge to serve.
    const now = Date.now();
    const { meta } = await env.DB.prepare("update runtime_input_requests set status = 'provided', decided_at = ?, decided_by = ?, noted_at = ? where id = ? and status = 'pending' and expires_at > ?")
      .bind(now, userId, now, requestId, now)
      .run();
    if (meta.changes !== 1) throw new InputError("conflict", "This request was already answered or expired.");
    try {
      if (r.custody === MODEL_CREDENTIAL_CUSTODY) await modelCredentialAnswered(env, s, values, userId);
      else if (r.custody === CLAUDE_SIGN_IN_CUSTODY) await claudeTokenAnswered(env, s, values, userId);
      else await custodyAnswered(env, s.org_id, r.custody, values, userId, r.custody_ref ?? null, s.id);
    } catch (e) {
      // Not taken (a malformed URL, the plan): the form stays open for another try.
      await env.DB.prepare("update runtime_input_requests set status = 'pending', decided_at = null, decided_by = null, noted_at = null where id = ?").bind(requestId).run();
      throw e;
    }
    await noteOutcome(env, r, "provided", []);
    await publish(env, r);
    return { status: "provided" as const, names: [] as string[] };
  }
  const sealed = await Promise.all([...values].map(async ([name, v]) => ({ name, enc: await sealForOrg(env, s.org_id, v, purpose(s.org_id, s.id, name)) })));
  const now = Date.now();
  // One batch: the request settles only if still pending, and the values land only with this answer (decided_by + decided_at).
  const mine =
    "(select status from runtime_input_requests where id = ?) = 'provided' and (select decided_by from runtime_input_requests where id = ?) = ? and (select decided_at from runtime_input_requests where id = ?) = ?";
  const [first] = await env.DB.batch([
    env.DB.prepare("update runtime_input_requests set status = 'provided', decided_at = ?, decided_by = ?, noted_at = ? where id = ? and status = 'pending' and expires_at > ?").bind(
      now,
      userId,
      now,
      requestId,
      now,
    ),
    ...sealed.map((v) =>
      env.DB.prepare(
        "insert into runtime_input_values (session_id, name, request_id, value_enc, updated_at, hosts) select ?, ?, ?, ?, ?, ? where " +
          mine +
          " on conflict (session_id, name) do update set request_id = excluded.request_id, value_enc = excluded.value_enc, updated_at = excluded.updated_at, hosts = excluded.hosts",
      ).bind(s.id, v.name, requestId, v.enc, now, r.hosts ?? null, requestId, requestId, userId, requestId, now),
    ),
  ]);
  if (first.meta.changes !== 1) throw new InputError("conflict", "This request was already answered or expired.");
  // The names as the agent's wait reports them (resultOf: those stored for this request, by name).
  await noteOutcome(env, r, "provided", sealed.map((v) => v.name).sort());
  await publish(env, r);
  const saved = await saveToVault(env, s, r, values, body.save, userId);
  return { status: "provided" as const, names: sealed.map((v) => v.name), ...saved };
}

/**
 * "Save to vault" on the form: the values just provided become an item in the answerer's personal vault or the org's (kind and fields
 * from vaultFromInput: never a one-time code). The answer already stands, so a save that fails says so without undoing it.
 */
async function saveToVault(env: RuntimeEnv, s: SessionRow, r: Row, values: Map<string, string>, raw: unknown, userId: string): Promise<{ saved?: string; saveError?: string }> {
  if (raw === undefined || raw === null) return {};
  const choice = inputSaveChoice.safeParse(raw);
  if (!choice.success) return { saveError: "save must be {scope: personal | shared}." };
  const item = vaultFromInput(fieldsOf(r), new Set(values.keys()));
  if (!item) return {};
  try {
    const name = await saveInputToVault(env, s.org_id, userId, choice.data.scope, {
      title: choice.data.title?.trim() || r.title,
      kind: item.kind,
      fields: item.fields.map(({ from: _from, ...f }) => f),
      values: Object.fromEntries(item.fields.map((f) => [f.key, values.get(f.from)!])),
    });
    return { saved: name };
  } catch (e) {
    console.error("inputs: could not save to the vault", e instanceof Error ? e.message : e);
    return { saveError: "The values were provided, but could not be saved to the vault." };
  }
}

/** A deleted session's requests and values (the destroy job). */
export async function deleteSessionInputs(env: RuntimeEnv, sessionId: string) {
  await env.DB.batch([
    env.DB.prepare("delete from runtime_input_values where session_id = ?").bind(sessionId),
    env.DB.prepare("delete from runtime_input_requests where session_id = ?").bind(sessionId),
  ]);
}
