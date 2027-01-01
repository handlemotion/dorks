import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import { opsRoutes } from "./ops/secrets";
import { createMiddleware } from "hono/factory";
import { getAuth, signInMethods, webOrigins } from "./auth";
import { cloudCredit } from "./cloud-credit/routes";
import { realtimeRoutes } from "./realtime/routes";
import { consumeJobs } from "./runtime/jobs";
import { autoResolveSweep } from "./runtime/autoResolve";
import type { RuntimeMessage } from "./runtime/jobs";
import { runtimeRoutes } from "./runtime/routes";
import { inputsApi } from "./runtime/inputs-api";
import { vaultApi } from "./runtime/vault-api";
import { rosterApi } from "./runtime/roster-api";
import { memberSettingsApi } from "./runtime/member-settings-api";
import { bridgeRoutes } from "./runtime/bridge";
import { macRoutes } from "./runtime/macRuntime";
import { vncRoutes } from "./runtime/vnc";
import { sweepRuntimes } from "./runtime/simulators";
import { customizeApi } from "./runtime/customize";
import { externalMcpRoutes } from "./mcp/server";
import { modelCredentialsApi } from "./runtime/modelCredentials-api";
import { dictationApi } from "./runtime/dictation-api";
import { appRoutes } from "./runtime/appRoutes";
import { settingsApi } from "./runtime/settings";
import { buildsApi } from "./runtime/buildRoutes";
import { sessionApi } from "./runtime/api";
import { importRoutes } from "./runtime/importRoutes";
import { prodlikeRoutes } from "./prodlike/routes";
import { tracesRoutes } from "./prodlike/tracesRoutes";
import { sweepCandidateVerifications } from "./prodlike/candidateVerification";
import { prodlikeUsageSweep } from "./prodlike/limits";
import { twinSweep } from "./prodlike/setup";
import { expireImports } from "./runtime/imports";
import { runtimeTick } from "./runtime/timers";
import { sweepBoatRefreshes } from "./runtime/boatAuth";
import { expireSignIns } from "./runtime/antigravity";
import { expireDevinSignIns } from "./runtime/devinSignIn";
import { expireSignIns as expireCodexSignIns } from "./runtime/codex";
import { automationRoutes } from "./automations/routes";
import { fireDueSchedules, sentryAutomations } from "./automations/store";
import { sentryWatchTick } from "./automations/sentry";
import { githubRoutes } from "./github/routes";
import { sweep } from "./cloud-credit/sweep";
import { billingRoutes } from "./billing-routes";
import { macRelay, revokeMac } from "./relay";
import { forgetAuth, session, type AppEnv } from "./session";
import { adoptOrphanMacs, ensurePersonalOrg } from "./personal-org";
import { actorToken, can, workspaceRole } from "./teams";
import { teams } from "./teams-routes";
import { appHandoff } from "./app-handoff";
import { profile } from "./profile";
import { pushRoutes } from "./pushRoutes";
import { bearer, displayCode, fail, newPairCode, newToken, normalizeCode, rateLimit, sha256 } from "./util";
import { captureException } from "@sentry/cloudflare";
import { withSentryLocal } from "./sentryLocal";
import { devEnv } from "./devD1";

export { MacRelay } from "./relay";
export { GithubGate } from "./github/gate";
export { DorkBrain } from "./runtime/brain";
export { CodemodeSandbox } from "./runtime/codemodeSandbox";
export { NerdContainer } from "./runtime/nerdContainer";

const PAIR_TTL_MS = 10 * 60_000;
const START_LIMIT = 10; // per IP per minute
const CLAIM_LIMIT = 20; // per IP per minute
const OTP_SEND_LIMIT = 5; // sign-in codes per IP per minute

const app = new Hono<AppEnv>();

// The web sign-in on dorks.build calls Better Auth from the browser, with the relay's session cookie (host-only on
// api.dorks.build, SameSite=Lax: dorks.build is the same site). Any other origin gets no CORS headers.
const allowWeb = cors({ origin: (origin) => origin, credentials: true });
const webCors = createMiddleware<AppEnv>((c, next) => (webOrigins(c.env).includes(c.req.header("origin") ?? "") ? allowWeb(c, next) : next()));
app.use("/api/auth/*", webCors);
app.use("/v1/sign-in-methods", webCors);
// dorks.build asks for the desktop app's handoff code with the browser's session (src/app-handoff.ts).
app.use("/v1/app-handoff", webCors);
// dorks.build/oauth/consent reads and answers external MCP OAuth consent with the browser's session (src/mcp/oauth.ts).
app.use("/v1/oauth/mcp/*", webCors);
// Browser onboarding and the hosted web app on dorks.build call these with the same session cookie:
// the org switcher and team routes, each org's UI API (secrets, MCP servers, ...), realtime tokens, profile, and billing.
app.use("/v1/orgs", webCors);
app.use("/v1/orgs/*", webCors);
app.use("/v1/realtime/*", webCors);
app.use("/v1/me/*", webCors);
app.use("/v1/billing/*", webCors);

app.onError((err) => {
  console.error(err);
  captureException(err); // Sentry Local in development (src/sentryLocal.ts); without a client (production) it does nothing
  return fail(500, "internal", "Something went wrong");
});
app.notFound(() => fail(404, "not_found", "Not found"));

app.get("/", (c) => c.json({ ok: true }));

const clientIp = (c: Context<AppEnv>) => c.req.header("cf-connecting-ip") ?? "unknown";

const limited = (key: string, limit: number) =>
  createMiddleware<AppEnv>(async (c, next) => {
    if (!(await rateLimit(c.env.DB, `${key}:${clientIp(c)}`, limit))) return fail(429, "limit", "Too many attempts, try again in a minute");
    await next();
  });

app.get("/v1/sign-in-methods", (c) => c.json(signInMethods(c.env)));
app.route("/", opsRoutes);
app.post("/api/auth/email-otp/send-verification-otp", limited("otp-send", OTP_SEND_LIMIT), (c) => getAuth(c.env).handler(c.req.raw));
app.on(["GET", "POST"], "/api/auth/*", async (c) => {
  const res = await getAuth(c.env).handler(c.req.raw);
  // A sign-out, a revoked session, a rename, a new active org or a team change: this isolate reads them again (src/util.ts AUTH_CACHE_MS).
  if (c.req.method === "POST") forgetAuth();
  return res;
});

// Teams: /v1/orgs*. Team management itself is Better Auth's /api/auth/organization/* (see src/teams.ts).
app.route("/", appHandoff);
// The account's picture and sessions, org logos, and the images themselves (src/profile.ts). Before /v1 teams and the session API.
app.route("/", profile);
// Push notifications: a member's devices and settings (/v1/push/*, src/pushRoutes.ts).
app.route("/", pushRoutes);
app.route("/v1", teams);
// Billing: /v1/billing/* (checkout, portal, overage, usage, plans). Stripe's webhook is Better Auth's /api/auth/stripe/webhook.
app.route("/v1/billing", billingRoutes);
app.route("/", cloudCredit);
// Realtime (s2.dev, docs/realtime.md): members' read tokens and commands; DEV-only bridge/cleanup routes for the e2e test.
app.route("/", realtimeRoutes);
// The org runtime (docs/org-runtime.md): org secrets; DEV-only session routes until the session API (phase 5).
app.route("/", runtimeRoutes);
// Secure inputs of cloud sessions (/v1/orgs/:orgId/api/dorks/:id/inputs*).
app.route("/", inputsApi);
// The vault (/v1/orgs/:orgId/api/vault*, and the Allow / Deny on an agent's vault card).
app.route("/", vaultApi);
// The member's model roster (/v1/orgs/:orgId/api/roster*, docs/roster.md).
app.route("/", rosterApi);
app.route("/", memberSettingsApi);
// Dictation on the member's own speech-to-text key (/v1/orgs/:orgId/api/dictation/*, docs/dictation.md).
app.route("/", dictationApi);
// Automations (src/automations): the UI API under /v1/orgs/:orgId/api/automations; the Dorks GitHub App's webhook and install links.
app.route("/", automationRoutes);
app.route("/", githubRoutes);
// The sandbox bridge's endpoints (HMAC-proved, no user session): s2 grant, lifecycle frames, rpc.
app.route("/", bridgeRoutes);
// A Mac worker's setup fetches the bridge (signed URL); its Computer tab is a VNC viewer (docs/mac-workers.md).
app.route("/", macRoutes);
app.route("/", vncRoutes);
// Customize for cloud orgs: MCP servers (/v1/orgs/:orgId/api/mcp-servers*).
app.route("/", customizeApi);
// External remote MCP server for third-party orchestrators (/mcp, OAuth 2.1 discovery and grant flow).
app.route("/", externalMcpRoutes);
// A dork's connect card: OpenRouter's PKCE sign-in callback (src/runtime/modelCredentials.ts).
app.route("/", modelCredentialsApi);
// apps/server's /api/github/repos, /api/snapshot, /api/usage and session PR subscriptions for cloud orgs (src/runtime/appRoutes.ts).
app.route("/", appRoutes);
// apps/server's /api/settings for a cloud org (src/runtime/settings.ts).
app.route("/", settingsApi);
// Builds for cloud orgs: machine setups whose image sessions start from (/v1/orgs/:orgId/api/builds*). Before the session API, whose
// middleware covers every path under /v1/orgs/:orgId/api.
app.route("/", buildsApi);
// Prod-like testing, v0: the org's data source and each session's database branch (src/prodlike). Before the session API too.
app.route("/", prodlikeRoutes);
app.route("/", tracesRoutes);
// The session API for cloud orgs: apps/server's UI API paths under the org (/v1/orgs/:orgId/api/dorks*).
app.route("/", sessionApi);
// Move to cloud: a team org's Mac uploads its sessions, transcripts and settings (src/runtime/imports.ts).
app.route("/", importRoutes);

async function macFromToken(c: Context<AppEnv>) {
  const token = bearer(c.req.raw);
  if (!token) return null;
  const mac = await c.env.DB.prepare("select id, user_id, name, org_id, kind from macs where token_hash = ? and revoked_at is null")
    .bind(await sha256(token))
    .first<{ id: string; user_id: string; name: string; org_id: string | null; kind: string }>();
  if (!mac) return null;
  // Paired by the pre-teams code: give it its user's personal org now.
  return { ...mac, org_id: mac.org_id ?? (await adoptOrphanMacs(c.env, mac.user_id)) };
}

/**
 * The session's server `:id` (a Mac or a hosted server, owned by an org): 404 when unknown or revoked, 403 when the
 * user is not a member of its org or their role lacks the permission (members use servers, admins manage them).
 */
async function serverAccess(c: Context<AppEnv>, need: "use" | "manage") {
  const mac = await c.env.DB.prepare("select id, user_id, org_id from macs where id = ? and revoked_at is null")
    .bind(c.req.param("id"))
    .first<{ id: string; user_id: string; org_id: string | null }>();
  if (!mac) return fail(404, "not_found", "No such Mac");
  mac.org_id ??= await adoptOrphanMacs(c.env, mac.user_id);
  const role = await workspaceRole(c.env, mac.org_id, c.get("userId"));
  if (!role) return fail(403, "forbidden", "Not your Mac");
  if (!can(role, { server: [need] })) return fail(403, "forbidden", "Only an owner or admin of this team can do that");
  return { id: mac.id, orgId: mac.org_id, role };
}

// --- Pairing ---

app.post("/v1/pair/start", limited("pair-start", START_LIMIT), async (c) => {
  const body = await c.req.json<{ name?: unknown }>().catch(() => ({}) as { name?: unknown });
  const name = (typeof body.name === "string" && body.name.trim().slice(0, 100)) || "Mac";
  const now = Date.now();
  // Claimed pairings stay pollable a little past expiry so the Mac can still collect its token.
  await c.env.DB.prepare("delete from pairings where expires_at < ?")
    .bind(now - PAIR_TTL_MS)
    .run();

  const pairId = crypto.randomUUID();
  const pollToken = newToken();
  const pollTokenHash = await sha256(pollToken);
  const expiresAt = now + PAIR_TTL_MS;
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = newPairCode();
    const inserted = await c.env.DB.prepare(
      `insert into pairings (id, code, poll_token_hash, name, expires_at, created_at) values (?, ?, ?, ?, ?, ?)
       on conflict (code) do nothing`,
    )
      .bind(pairId, code, pollTokenHash, name, expiresAt, now)
      .run();
    if (inserted.meta.changes === 1) return c.json({ pairId, pollToken, code: displayCode(code), expiresAt });
  }
  return fail(500, "internal", "Could not allocate a pair code");
});

app.post("/v1/pair/poll", async (c) => {
  const body = await c.req.json<{ pollToken?: unknown }>().catch(() => ({}) as { pollToken?: unknown });
  const pollToken = bearer(c.req.raw) ?? (typeof body.pollToken === "string" ? body.pollToken : null);
  if (!pollToken) return fail(401, "forbidden", "Missing poll token");
  const row = await c.env.DB.prepare(
    `select p.id, p.mac_id, p.mac_token, p.expires_at, p.user_id, m.org_id from pairings p left join macs m on m.id = p.mac_id
     where p.poll_token_hash = ?`,
  )
    .bind(await sha256(pollToken))
    .first<{
      id: string;
      mac_id: string | null;
      mac_token: string | null;
      expires_at: number;
      user_id: string | null;
      org_id: string | null;
    }>();
  const gone = () => fail(404, "not_found", "Pairing expired or already completed");
  if (!row) return gone();
  if (!row.mac_id) return row.expires_at < Date.now() ? gone() : c.json({ status: "pending" });
  if (!row.mac_token) return gone();
  // Deliver the token exactly once.
  const taken = await c.env.DB.prepare("update pairings set mac_token = null where id = ? and mac_token is not null").bind(row.id).run();
  if (taken.meta.changes !== 1) return gone();
  const orgId = row.org_id ?? (row.user_id ? await adoptOrphanMacs(c.env, row.user_id) : null);
  return c.json({ status: "claimed", macId: row.mac_id, macToken: row.mac_token, orgId });
});

app.post("/v1/pair/claim", limited("pair-claim", CLAIM_LIMIT), session, async (c) => {
  const body = await c.req.json<{ code?: unknown; orgId?: unknown }>().catch(() => ({}) as { code?: unknown; orgId?: unknown });
  const code = typeof body.code === "string" ? normalizeCode(body.code) : "";
  if (code.length !== 8) return fail(400, "invalid", "A pair code has 8 characters");
  const userId = c.get("userId");
  // The Mac joins the org named in the body, else the session's active org, else the user's personal org.
  const orgId = (typeof body.orgId === "string" && body.orgId) || c.get("activeOrgId") || (await ensurePersonalOrg(c.env, userId));
  const role = orgId ? await workspaceRole(c.env, orgId, userId) : null;
  if (!orgId || !role) return fail(404, "not_found", "No such organization");
  if (!can(role, { server: ["manage"] })) return fail(403, "forbidden", "Only an owner or admin of this team can add a Mac");
  const macId = crypto.randomUUID();
  const macToken = newToken();
  const now = Date.now();
  const claimable = "code = ? and user_id is null and expires_at > ?";
  // One transaction: the Mac row exists only if this claim wins the pairing.
  const [, claimed] = await c.env.DB.batch([
    c.env.DB.prepare(`insert into macs (id, user_id, org_id, name, token_hash, created_at) select ?, ?, ?, name, ?, ? from pairings where ${claimable}`).bind(
      macId,
      userId,
      orgId,
      await sha256(macToken),
      now,
      code,
      now,
    ),
    c.env.DB.prepare(`update pairings set user_id = ?, mac_id = ?, mac_token = ? where ${claimable} returning name`).bind(userId, macId, macToken, code, now),
  ]);
  const name = (claimed.results[0] as { name: string } | undefined)?.name;
  if (!name) return fail(404, "not_found", "Unknown or expired code");
  return c.json({ macId, name, orgId });
});

// --- The Mac ---

/** Who am I: a server calls it each time its link opens to learn its org, kind and who paired it. The body is ignored. */
app.patch("/v1/mac", async (c) => {
  const mac = await macFromToken(c);
  if (!mac) return fail(401, "forbidden", "Unknown or revoked Mac token");
  const pairedBy = await c.env.DB.prepare('select id, name, email from "user" where id = ?').bind(mac.user_id).first<{ id: string; name: string; email: string }>();
  return c.json({ macId: mac.id, name: mac.name, orgId: mac.org_id, kind: mac.kind, pairedBy });
});

app.delete("/v1/mac", async (c) => {
  const mac = await macFromToken(c);
  if (!mac) return fail(401, "forbidden", "Unknown or revoked Mac token");
  await revokeMac(c.env, mac.id);
  return c.json({});
});

app.get("/v1/mac/connect", async (c) => {
  if (c.req.header("upgrade")?.toLowerCase() !== "websocket") return fail(426, "invalid", "Expected a WebSocket upgrade");
  const mac = await macFromToken(c);
  if (!mac) return fail(401, "forbidden", "Unknown or revoked Mac token");
  return macRelay(c.env, mac.id).fetch("https://relay/connect", { headers: { upgrade: "websocket", "x-mac-id": mac.id } });
});

// --- The phone ---

/**
 * Every server of every org the user belongs to: their personal org's Macs first, then each team's servers, with the
 * org (name, logo, personal) and the user's role in it, so a client can group a switcher by `orgId`.
 */
app.get("/v1/macs", session, async (c) => {
  const { results } = await c.env.DB.prepare(
    `select m.id, m.name, m.kind, m.last_seen_at, m.org_id, o.name as org_name, o.logo as org_logo,
       o."personalUserId" is not null as personal, mem.role
     from macs m
     join "member" mem on mem."organizationId" = m.org_id and mem."userId" = ?
     join "organization" o on o.id = m.org_id
     where m.revoked_at is null
     order by personal desc, o."createdAt", m.created_at`,
  )
    .bind(c.get("userId"))
    .all<{
      id: string;
      name: string;
      kind: string;
      last_seen_at: number | null;
      org_id: string;
      org_name: string;
      org_logo: string | null;
      personal: number;
      role: string;
    }>();
  const macs = await Promise.all(
    results.map(async (m) => ({
      id: m.id,
      name: m.name,
      kind: m.kind,
      online: await macRelay(c.env, m.id).online(),
      lastSeenAt: m.last_seen_at,
      orgId: m.org_id,
      org: { id: m.org_id, name: m.org_name, logo: m.org_logo, personal: !!m.personal },
      role: m.role,
    })),
  );
  return c.json(macs);
});

app.delete("/v1/macs/:id", session, async (c) => {
  const mac = await serverAccess(c, "manage");
  if (mac instanceof Response) return mac;
  await revokeMac(c.env, mac.id);
  return c.json({});
});

app.all("/v1/macs/:id/api/*", session, async (c) => {
  const mac = await serverAccess(c, "use");
  if (mac instanceof Response) return mac;
  const macId = mac.id;
  // Who is asking, signed: the server trusts this JWT (verified against /api/auth/jwks), never the relay itself.
  const actor = await actorToken(c.env, c.get("user"), mac.orgId, mac.role);
  if (!actor) return fail(403, "forbidden", "Not your Mac");
  const url = new URL(c.req.url);
  url.searchParams.delete("access_token"); // the phone's token never reaches the Mac
  const path = url.pathname.slice(`/v1/macs/${macId}`.length) + url.search;
  // Only content-type, accept and the relay's own x-dorks-actor cross; the phone's Authorization and cookies stay here.
  const headers = new Headers({ "x-relay-path": path, "x-dorks-actor": actor.token });
  for (const name of ["content-type", "accept", "content-length"]) {
    const value = c.req.header(name);
    if (value) headers.set(name, value);
  }
  const hasBody = c.req.method !== "GET" && c.req.method !== "HEAD";
  return macRelay(c.env, macId).fetch("https://relay/relay", {
    method: c.req.method,
    headers,
    body: hasBody ? c.req.raw.body : undefined,
    signal: c.req.raw.signal,
  });
});

// In development the handler reports to Sentry Local (src/sentryLocal.ts, docs/sentry-local.md); in production it runs as it is.
export default withSentryLocal({
  fetch: (request, env, ctx) => app.fetch(request, devEnv(env), ctx),
  // Cron Triggers (wrangler.jsonc). Every 10 minutes: overage minutes whose report to Stripe failed go out. Every minute: the
  // cloud credit sweep (meters Boat minutes into recordUsage, enforces limits) and the runtime's timers and unsent box jobs.
  // Awaited so /__scheduled answers once done; one failing does not stop the other.
  scheduled: async (controller, env) => {
    if (controller.cron === "*/10 * * * *") {
      const tasks = await Promise.allSettled([
        prodlikeUsageSweep(env, controller.scheduledTime), // production-like testing's trace usage, hourly (src/prodlike/limits.ts)
        autoResolveSweep(env, controller.scheduledTime), // dorks' finished workers go to Done (src/runtime/autoResolve.ts)
      ]);
      for (const r of tasks) if (r.status === "rejected") console.error("10-minute cron:", r.reason instanceof Error ? r.reason.message : r.reason);
    } else {
      // Automation schedules are evaluated at the tick's scheduledTime.
      const tasks = await Promise.allSettled([
        sweep(env),
        runtimeTick(env),
        fireDueSchedules(env, controller.scheduledTime),
        expireImports(env),
        expireSignIns(env), // Antigravity sign-ins nobody finished (src/runtime/antigravity.ts)
        expireDevinSignIns(env),
        expireCodexSignIns(env), // and Codex's (src/runtime/codex.ts)
        twinSweep(env, controller.scheduledTime), // hosted production-like data projects: retention after a downgrade, hourly usage (src/prodlike/setup.ts)
        sweepCandidateVerifications(env),
        sweepBoatRefreshes(env), // Boat sign-in refreshes whose answer was lost, repeated inside Boat's grace minute (src/runtime/boatAuth.ts)
        sweepRuntimes(env), // Mac VMs and simulator leases that outlived their worker or deadline (src/runtime/simulators.ts)
        sentryAutomations(env).then((rows) => sentryWatchTick(env, rows)), // automations' Sentry triggers (src/automations/sentry.ts)
      ]);
      for (const r of tasks) if (r.status === "rejected") console.error("minute cron:", r.reason instanceof Error ? r.reason.message : r.reason);
    }
  },
  // The runtime's box jobs (src/runtime/jobs.ts).
  queue: (batch, env) => consumeJobs(batch as MessageBatch<RuntimeMessage>, env),
} satisfies ExportedHandler<Env, RuntimeMessage>);
