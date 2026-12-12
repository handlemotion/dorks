// The runtime's routes for this phase (docs/org-runtime.md, phase 3): an org's secrets. The session API itself (create, message,
// archive, delete, events) is phase 5; until then the /v1/dev/runtime/* routes, with DEV=1 only, drive sessions for
// scripts/runtime-e2e.mjs: create one, feed the inputs a bridge will send (phase 4), read its row, jobs and timers, delete it.
import { Hono, type Context } from "hono";
import { createMiddleware } from "hono/factory";
import { session, type AppEnv } from "../session";
import { can, workspaceRole } from "../teams";
import { fail } from "../util";
import type { Input } from "./core";
import type { RuntimeEnv } from "./env";
import { runtimeEngine, SessionRefused } from "./engine";
import { devJobFaults } from "./jobs";
import { mcpServerConfigs } from "./mcp";
import { skillBundle, skillRefs, SkillError } from "./skills";
import { devFaults } from "./lifecycle";
import { deleteSession, dispatch, getSession, RuntimeNotConfigured, startSession } from "./lifecycle";
import { answerInput, canAnswerInput, InputError, pendingInputs, requestInput } from "./inputs";
import { BOAT_OAUTH } from "./boatAuth";
import { deleteSecret, MAX_SECRET_BYTES, SECRET_NAME, secretNames, SecretsUnavailable, setSecret } from "./secrets";

type RtEnv = AppEnv & { Variables: { role: string } };
export const runtimeRoutes = new Hono<RtEnv>();
const renv = (c: Context<RtEnv>) => c.env as RuntimeEnv;

/** The user's role in the org named by :orgId; 404 for a non-member, so an org's existence is not revealed. */
const member = createMiddleware<RtEnv>(async (c, next) => {
  const role = await workspaceRole(c.env, c.req.param("orgId")!, c.get("userId"));
  if (!role) return fail(404, "not_found", "No such team");
  c.set("role", role);
  await next();
});

const secretsError = (e: unknown) => {
  if (e instanceof SecretsUnavailable) return fail(503, "not_configured", "Org secrets are not configured on this server");
  throw e;
};

/** Names and update times of the org's secrets; never values. Members. */
runtimeRoutes.get("/v1/orgs/:orgId/runtime/secrets", session, member, async (c) => c.json({ secrets: await secretNames(renv(c), c.req.param("orgId")!) }));

/** {value}: sets one secret. Owners and admins. */
runtimeRoutes.put("/v1/orgs/:orgId/runtime/secrets/:name", session, member, async (c) => {
  const orgId = c.req.param("orgId")!;
  const name = c.req.param("name")!;
  if (!can(c.get("role"), { server: ["manage"] })) return fail(403, "forbidden", "Only an owner or admin of this team can change its secrets");
  if (!SECRET_NAME.test(name)) return fail(400, "invalid", "A secret's name is A-Z, 0-9 and _, starting with a letter, at most 64");
  if (name === BOAT_OAUTH) return fail(400, "invalid", "BOAT_OAUTH is Boat's sign-in: use Connect Boat (POST /v1/orgs/:orgId/api/boat/sign-in)");
  const body = (await c.req.json().catch(() => null)) as { value?: unknown } | null;
  const value = body?.value;
  if (typeof value !== "string" || !value || new TextEncoder().encode(value).length > MAX_SECRET_BYTES) return fail(400, "invalid", "value must be a non-empty string of at most 16 KB");
  try {
    await setSecret(renv(c), orgId, name, value, c.get("userId"));
  } catch (e) {
    return secretsError(e);
  }
  return c.json({ name });
});

runtimeRoutes.delete("/v1/orgs/:orgId/runtime/secrets/:name", session, member, async (c) => {
  if (!can(c.get("role"), { server: ["manage"] })) return fail(403, "forbidden", "Only an owner or admin of this team can change its secrets");
  if (!(await deleteSecret(renv(c), c.req.param("orgId")!, c.req.param("name")!))) return fail(404, "not_found", "No such secret");
  return c.json({});
});

// --- DEV=1 only: what phases 4 and 5 will call in-process, for the e2e test.
const devOnly = createMiddleware<RtEnv>(async (c, next) => {
  if (c.env.DEV !== "1") return fail(404, "not_found", "Not found");
  await next();
});

/** Inputs the e2e may feed: those a bridge or a client will send in later phases. */
const DEV_INPUTS = new Set<Input["t"]>(["wake_failed", "sleep_due", "agent_ready", "turn_started", "turn_idle", "user_message", "agent_exited", "archive", "unarchive", "interrupt"]);

runtimeRoutes.post("/v1/dev/runtime/orgs/:orgId/sessions", devOnly, session, member, async (c) => {
  const orgId = c.req.param("orgId")!;
  const body = (await c.req.json().catch(() => ({}))) as { title?: string; instructions?: string; repo?: string; model?: string; engine?: boolean; buildId?: string };
  const req = {
    instructions: body.instructions || "Say hello.",
    repo: body.repo,
    model: body.model,
    title: body.title ?? "",
    by: { id: c.get("userId"), name: c.get("user").name },
    // scripts/resize-e2e.mjs: a session on a build, so its box has a size to grow from.
    ...(typeof body.buildId === "string" ? { buildId: body.buildId } : {}),
  };
  try {
    // engine: through SessionEngine (its preflight refusals, as automations see them); otherwise startSession directly.
    if (body.engine) return c.json(await runtimeEngine(renv(c)).startSession(orgId, { ...req, mode: body.repo ? "code" : "chat" }));
    return c.json(await startSession(renv(c), orgId, req));
  } catch (e) {
    if (e instanceof SessionRefused) return fail(412, "refused", e.message);
    if (e instanceof RangeError) return fail(400, "invalid", e.message);
    if (e instanceof RuntimeNotConfigured) return fail(412, "not_configured", e.message);
    throw e;
  }
});

/** SessionEngine.sessions(org, ids), as automations read their runs' sessions: ?ids=a,b,c. */
runtimeRoutes.get("/v1/dev/runtime/orgs/:orgId/engine-sessions", devOnly, session, member, async (c) => {
  const ids = (c.req.query("ids") ?? "").split(",").filter(Boolean).slice(0, 200);
  return c.json(Object.fromEntries(await runtimeEngine(renv(c)).sessions(c.req.param("orgId")!, ids)));
});

/** What the bridge gets for skills: configure's refs, and the skill rpc's bundle (?name=), as the bridge endpoints serve them. */
runtimeRoutes.get("/v1/dev/runtime/orgs/:orgId/skill-bundle", devOnly, session, member, async (c) => {
  const name = c.req.query("name");
  if (!name) return c.json(await skillRefs(renv(c), c.req.param("orgId")!));
  try {
    return c.json(await skillBundle(renv(c), c.req.param("orgId")!, name));
  } catch (e) {
    if (e instanceof SkillError) return fail(e.status as 400, e.code, e.message);
    throw e;
  }
});

/** What configure will hand the bridge (mcpServerConfigs): values in clear, so DEV only and owners/admins only. */
runtimeRoutes.get("/v1/dev/runtime/orgs/:orgId/mcp-configs", devOnly, session, member, async (c) => {
  if (!can(c.get("role"), { server: ["manage"] })) return fail(403, "forbidden", "owners and admins only");
  return c.json(await mcpServerConfigs(renv(c), c.req.param("orgId")!));
});

/** {holdReplace}: replace jobs fail and retry while on (this isolate), so a replacement stays pending. */
runtimeRoutes.post("/v1/dev/runtime/job-faults", devOnly, session, async (c) => {
  const { holdReplace, holdDestroy } = (await c.req.json().catch(() => ({}))) as { holdReplace?: boolean; holdDestroy?: boolean };
  if (holdReplace !== undefined) devJobFaults.holdReplace = !!holdReplace;
  if (holdDestroy !== undefined) devJobFaults.holdDestroy = !!holdDestroy;
  return c.json(devJobFaults);
});

/** What is left of an org's runtime (works after the org is deleted): sessions, pending jobs, secrets, the deletion row. */
runtimeRoutes.get("/v1/dev/runtime/remnants/:orgId", devOnly, session, async (c) => {
  const org = c.req.param("orgId")!;
  const one = (sql: string) =>
    c.env.DB.prepare(sql)
      .bind(org)
      .first<{ n: number }>()
      .then((r) => r?.n ?? 0);
  return c.json({
    sessions: await one("select count(*) as n from runtime_sessions where org_id = ?"),
    pendingJobs: await one("select count(*) as n from runtime_jobs j join runtime_sessions s on s.id = j.session_id where s.org_id = ? and j.done_at is null"),
    secrets: await one("select count(*) as n from org_secrets where org_id = ?"),
    mcpServers: await one("select count(*) as n from org_mcp_servers where org_id = ?"),
    mcpSignIns: await one("select count(*) as n from org_mcp_oauth_pending where org_id = ?"),
    skills: await one("select count(*) as n from org_skills where org_id = ?"),
    builds: await one("select count(*) as n from builds where org_id = ?"),
    buildRuns: await one("select count(*) as n from build_runs where org_id = ?"),
    buildImages: await one("select count(*) as n from build_forgets where org_id = ?"),
    deletion: await one("select count(*) as n from runtime_org_deletions where org_id = ?"),
  });
});

/** The session (404 unless it is the org's and the user is a member). */
const devSession = async (c: Context<RtEnv>) => {
  const s = await getSession(renv(c), c.req.param("sessionId")!);
  if (!s || s.org_id !== c.req.param("orgId") || !(await workspaceRole(c.env, s.org_id, c.get("userId")))) return null;
  return s;
};

runtimeRoutes.get("/v1/dev/runtime/orgs/:orgId/sessions/:sessionId", devOnly, session, async (c) => {
  const s = await devSession(c);
  if (!s) return fail(404, "not_found", "No such worker");
  const [jobs, timers, outbox] = await Promise.all([
    c.env.DB.prepare("select kind, gen, box_id, created_at, sent_at, done_at, error from runtime_jobs where session_id = ? order by created_at").bind(s.id).all(),
    c.env.DB.prepare("select name, due_at from runtime_timers where session_id = ?").bind(s.id).all(),
    c.env.DB.prepare("select cid, created_at, sent_at from runtime_command_outbox where session_id = ? order by created_at").bind(s.id).all(),
  ]);
  return c.json({ session: s, jobs: jobs.results, timers: timers.results, outbox: outbox.results });
});

/** {commandAppend: n}: the next n command appends fail (this isolate; wrangler dev runs one), to exercise the cron's resend. */
runtimeRoutes.post("/v1/dev/runtime/faults", devOnly, session, async (c) => {
  const { commandAppend } = (await c.req.json().catch(() => ({}))) as { commandAppend?: number };
  devFaults.commandAppend = Math.max(0, Math.min(10, Number(commandAppend) || 0));
  return c.json(devFaults);
});

runtimeRoutes.post("/v1/dev/runtime/orgs/:orgId/sessions/:sessionId/input", devOnly, session, async (c) => {
  const s = await devSession(c);
  if (!s) return fail(404, "not_found", "No such worker");
  const { t, queued } = (await c.req.json().catch(() => ({}))) as { t?: Input["t"]; queued?: boolean };
  if (!t || !DEV_INPUTS.has(t)) return fail(400, "invalid", `t must be one of ${[...DEV_INPUTS].join(", ")}`);
  return c.json({ result: await dispatch(renv(c), s.id, { t } as Input, queued === undefined ? {} : { queued }) });
});

/** A PR event as prStore.ts sends one (by "github", with its kinds), for crew-e2e's quiet reports: {text, kinds}. */
runtimeRoutes.post("/v1/dev/runtime/orgs/:orgId/sessions/:sessionId/notify", devOnly, session, async (c) => {
  const s = await devSession(c);
  if (!s) return fail(404, "not_found", "No such worker");
  const b = (await c.req.json().catch(() => ({}))) as { text?: string; kinds?: string[] };
  const cid = `dev-notify-${crypto.randomUUID()}`;
  const body = JSON.stringify({ t: "notify", id: cid, text: b.text ?? "", kinds: b.kinds ?? [], prs: [] });
  return c.json({ cid, result: await dispatch(renv(c), s.id, { t: "notify" }, { queued: true, command: { cid, body, by: "github" } }) });
});

runtimeRoutes.delete("/v1/dev/runtime/orgs/:orgId/sessions/:sessionId", devOnly, session, async (c) => {
  const s = await devSession(c);
  if (!s) return fail(404, "not_found", "No such worker");
  await deleteSession(renv(c), s.id);
  return c.json({});
});

/** What the bridge's `input` op does when the agent asks (requestInput), for the e2e and smoke: {title, fields, description?}. */
runtimeRoutes.post("/v1/dev/runtime/orgs/:orgId/sessions/:sessionId/inputs", devOnly, session, async (c) => {
  const s = await devSession(c);
  if (!s) return fail(404, "not_found", "No such worker");
  try {
    return c.json(await requestInput(renv(c), s, (await c.req.json().catch(() => ({}))) as Record<string, unknown>));
  } catch (e) {
    if (e instanceof InputError) return fail(e.status, e.code, e.message);
    throw e;
  }
});

// Secure inputs (src/runtime/inputs.ts), until the session API (#32) serves them: the card's pending requests, and the answer by the
// session's starter or an org owner/admin.
runtimeRoutes.get("/v1/dev/runtime/orgs/:orgId/sessions/:sessionId/inputs", devOnly, session, async (c) => {
  const s = await devSession(c);
  if (!s) return fail(404, "not_found", "No such worker");
  return c.json({ inputs: await pendingInputs(renv(c), s.id) });
});

runtimeRoutes.post("/v1/dev/runtime/orgs/:orgId/sessions/:sessionId/inputs/:requestId", devOnly, session, async (c) => {
  const s = await devSession(c);
  if (!s) return fail(404, "not_found", "No such worker");
  if (!(await canAnswerInput(renv(c), s, c.get("userId")))) return fail(403, "forbidden", "Only who started this worker, or an owner or admin of the team, can answer");
  const body = (await c.req.json().catch(() => ({}))) as { values?: unknown; dismiss?: unknown };
  try {
    return c.json(await answerInput(renv(c), s, c.req.param("requestId")!, body, c.get("userId")));
  } catch (e) {
    if (e instanceof InputError) return fail(e.status, e.code, e.message);
    throw e;
  }
});
