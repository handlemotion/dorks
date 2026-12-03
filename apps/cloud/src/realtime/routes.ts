import { Hono, type Context } from "hono";
import { createMiddleware } from "hono/factory";
import { isPaidPlan, planForOrg } from "../entitlements";
import { session, type AppEnv } from "../session";
import { workspaceRole } from "../teams";
import { fail, rateLimit } from "../util";
import { NameError, RealtimeError, realtimeFromEnv, S2Error, type Realtime } from "./index.ts";

// Members' realtime routes (docs/realtime.md). Membership is checked here, from D1, before anything is issued; the s2 token
// itself then confines the client to one session's events stream, so a client of another org is refused twice: here (404)
// and by s2 (403), whatever stream name it tries. The /v1/dev/realtime/* routes expose, with DEV=1 only, what the org
// runtime calls in-process (bridge connect over its HMAC-proved rpc, session and org deletion) to scripts/realtime-e2e.mjs.

type RtEnv = AppEnv & { Variables: { rt: Realtime } };
export const realtimeRoutes = new Hono<RtEnv>();

const configured = createMiddleware<RtEnv>(async (c, next) => {
  const rt = realtimeFromEnv(c.env as never);
  if (!rt) return fail(412, "not_configured", "Realtime is not configured (S2_ACCESS_TOKEN, S2_BASIN)");
  c.set("rt", rt);
  await next();
});

const member = createMiddleware<RtEnv>(async (c, next) => {
  if (!(await workspaceRole(c.env, c.req.param("orgId")!, c.get("userId")))) return fail(404, "not_found", "No such team");
  await next();
});

/** The session must be one of this org's runtime sessions (runtime_sessions), not being deleted: 404 otherwise. */
const orgSession = createMiddleware<RtEnv>(async (c, next) => {
  const row = await c.env.DB.prepare("select org_id, deleting from runtime_sessions where id = ?").bind(c.req.param("sessionId")!).first<{ org_id: string; deleting: number }>();
  if (!row || row.org_id !== c.req.param("orgId") || row.deleting) return fail(404, "not_found", "No such session");
  await next();
});

const devOnly = createMiddleware<RtEnv>(async (c, next) => {
  if (c.env.DEV !== "1") return fail(404, "not_found", "Not found");
  await next();
});

/** Token issuance is an s2 account op ($0.10 per 1,000): a client renews every ~10 minutes, so 30 a minute is generous. */
const READ_TOKENS_PER_MINUTE = 30;
const COMMANDS_PER_MINUTE = 120;
/** A client sends one every ~20 s while open; a few tabs and devices fit. */
const PRESENCE_PER_MINUTE = 20;

const handle = (e: unknown) => {
  if (e instanceof NameError) return fail(400, "invalid", e.message);
  if (e instanceof RealtimeError) return fail(e.status, e.code, e.message);
  if (e instanceof S2Error) {
    console.error("realtime", e.message);
    return fail(502, "bad_gateway", `s2 refused: ${e.code}`);
  }
  throw e;
};

const params = (c: Context<RtEnv>) => ({ orgId: c.req.param("orgId")!, sessionId: c.req.param("sessionId")! });

/** A read-only token for one session's events, for 10 minutes: {token, expiresAt, basin, stream, url}. */
realtimeRoutes.post("/v1/realtime/orgs/:orgId/sessions/:sessionId/read-token", configured, session, member, orgSession, async (c) => {
  if (!(await rateLimit(c.env.DB, `rt-read:${c.get("userId")}`, READ_TOKENS_PER_MINUTE))) return fail(429, "limit", "Too many token requests");
  const { orgId, sessionId } = params(c);
  try {
    return c.json(await c.get("rt").readToken(orgId, sessionId));
  } catch (e) {
    return handle(e);
  }
});

/** {cid, command}: appends the command (any JSON) for the session's bridge, once per cid. -> {seq} */
realtimeRoutes.post("/v1/realtime/orgs/:orgId/sessions/:sessionId/commands", configured, session, member, orgSession, async (c) => {
  if (!(await rateLimit(c.env.DB, `rt-cmd:${c.get("userId")}`, COMMANDS_PER_MINUTE))) return fail(429, "limit", "Too many commands");
  const body = await c.req.json<{ cid?: unknown; command?: unknown }>().catch(() => ({}) as { cid?: unknown; command?: unknown });
  if (typeof body.cid !== "string" || body.command === undefined) return fail(400, "invalid", "Expected {cid, command}");
  const { orgId, sessionId } = params(c);
  try {
    // A message's frame id is its cid: the bridge dedupes and acks by it (@dorks/shared CommandFrame).
    const command = body.command as Record<string, unknown>;
    const frame = command && typeof command === "object" && command.t === "user_message" ? { ...command, id: body.cid } : body.command;
    return c.json(await c.get("rt").sendCommand(orgId, sessionId, { cid: body.cid, body: JSON.stringify(frame), by: c.get("userId") }));
  } catch (e) {
    return handle(e);
  }
});

/** A read-only token for the org's live streams (feed and presence), for 10 minutes. */
realtimeRoutes.post("/v1/realtime/orgs/:orgId/live-token", configured, session, member, async (c) => {
  if (!(await rateLimit(c.env.DB, `rt-read:${c.get("userId")}`, READ_TOKENS_PER_MINUTE))) return fail(429, "limit", "Too many token requests");
  try {
    const orgId = c.req.param("orgId")!;
    const presence = isPaidPlan(await planForOrg(c.env, orgId));
    return c.json(await c.get("rt").liveToken(orgId, undefined, presence));
  } catch (e) {
    return handle(e);
  }
});

/** A member's presence heartbeat: any small JSON state (e.g. {sessionId, typing}); `by` is set from the session. -> {seq} */
realtimeRoutes.post("/v1/realtime/orgs/:orgId/presence", configured, session, member, async (c) => {
  if (!isPaidPlan(await planForOrg(c.env, c.req.param("orgId")!))) return fail(403, "plan_required", "Workspace presence comes with Dorks Teams");
  if (!(await rateLimit(c.env.DB, `rt-presence:${c.get("userId")}`, PRESENCE_PER_MINUTE))) return fail(429, "limit", "Too many heartbeats");
  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) return fail(400, "invalid", "Expected a JSON object");
  try {
    return c.json(await c.get("rt").publishPresence(c.req.param("orgId")!, c.get("userId"), { ...body, name: c.get("user").name }));
  } catch (e) {
    return handle(e);
  }
});

// --- DEV=1 only: what the org runtime calls in-process ---

/** publishFeed, which the org runtime calls after a D1 change. */
realtimeRoutes.post("/v1/dev/realtime/orgs/:orgId/feed", devOnly, configured, async (c) => {
  try {
    return c.json(await c.get("rt").publishFeed(c.req.param("orgId")!, await c.req.json().catch(() => ({}))));
  } catch (e) {
    return handle(e);
  }
});

realtimeRoutes.post("/v1/dev/realtime/orgs/:orgId/sessions/:sessionId/bridge", devOnly, configured, async (c) => {
  const { orgId, sessionId } = params(c);
  const ttl = Number(c.req.query("ttlMs") ?? "") || undefined;
  try {
    return c.json(await c.get("rt").bridgeConnect(orgId, sessionId, { ttlMs: ttl }));
  } catch (e) {
    return handle(e);
  }
});

realtimeRoutes.post("/v1/dev/realtime/orgs/:orgId/sessions/:sessionId/bridge-token", devOnly, configured, async (c) => {
  const { orgId, sessionId } = params(c);
  const ttl = Number(c.req.query("ttlMs") ?? "") || undefined;
  try {
    return c.json(await c.get("rt").bridgeToken(orgId, sessionId, ttl));
  } catch (e) {
    return handle(e);
  }
});

/** A read token with a chosen TTL (the e2e test proves an expired one is refused), without a session. */
realtimeRoutes.post("/v1/dev/realtime/orgs/:orgId/sessions/:sessionId/read-token", devOnly, configured, async (c) => {
  const { orgId, sessionId } = params(c);
  try {
    return c.json(await c.get("rt").readToken(orgId, sessionId, Number(c.req.query("ttlMs") ?? "") || undefined));
  } catch (e) {
    return handle(e);
  }
});

realtimeRoutes.delete("/v1/dev/realtime/orgs/:orgId/sessions/:sessionId", devOnly, configured, async (c) => {
  const { orgId, sessionId } = params(c);
  try {
    return c.json(await c.get("rt").deleteSession(orgId, sessionId));
  } catch (e) {
    return handle(e);
  }
});

realtimeRoutes.delete("/v1/dev/realtime/orgs/:orgId", devOnly, configured, async (c) => {
  try {
    return c.json(await c.get("rt").deleteOrg(c.req.param("orgId")!));
  } catch (e) {
    return handle(e);
  }
});
