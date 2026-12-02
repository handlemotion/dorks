// Customize for cloud orgs (docs/org-runtime.md, phase 10): apps/server's /api/mcp-servers routes under the org. Members see the
// servers (names, never values); owners and admins change them, as they change a team server's settings (docs/cloud.md, "Roles").
import { Hono, type Context } from "hono";
import { createMiddleware } from "hono/factory";
import { session, type AppEnv } from "../session";
import { can, workspaceRole } from "../teams";
import { fail } from "../util";
import type { RuntimeEnv } from "./env";
import { deleteMcpServer, listMcpServers, McpInvalid, putMcpServer } from "./mcp";
import { callbackUri, finishMcpSignIn, signOutMcp, startMcpSignIn } from "./mcpOAuth";
import { CALLBACK_PATH, callbackPage, CLIENT_METADATA_PATH, clientMetadata, OAuthError } from "./mcpOAuthFlow";
import { publishSettings } from "../realtime/index.ts";
import { deleteSecret, MAX_SECRET_BYTES, RUNTIME_SECRETS, SECRET_NAME, secretNames, SecretsUnavailable, setSecret } from "./secrets";
import { deleteSkill, installSkills, listSkills, resolveSkills, SkillError, updateSkill, useGitHosts } from "./skills";

type CEnv = AppEnv & { Variables: { role: string } };
export const customizeApi = new Hono<CEnv>();
const renv = (c: Context<CEnv>) => c.env as RuntimeEnv;
const org = (c: Context<CEnv>) => c.req.param("orgId")!;

const member = createMiddleware<CEnv>(async (c, next) => {
  const role = await workspaceRole(c.env, org(c), c.get("userId"));
  if (!role) return fail(404, "not_found", "No such team");
  c.set("role", role);
  await next();
});
const admin = createMiddleware<CEnv>(async (c, next) => {
  if (!can(c.get("role"), { server: ["manage"] })) return fail(403, "forbidden", "Only an owner or admin of this team can change its Customize settings");
  await next();
});
const handled = (e: unknown) => {
  if (e instanceof McpInvalid) return fail(400, "invalid", e.message);
  if (e instanceof SecretsUnavailable) return fail(503, "not_configured", "Org secrets are not configured on this server");
  if (e instanceof OAuthError) return fail(OAUTH_STATUS[e.code], e.code, e.message);
  throw e;
};
/** apps/server's AppFail statuses for the sign-in's codes. */
export const OAUTH_STATUS = { not_found: 404, invalid: 400, failed: 502, not_configured: 409 } as const;

// Provider authorization servers fetch this public document using the client ID.
customizeApi.get(CLIENT_METADATA_PATH, (c) => {
  const origin = new URL(c.env.BETTER_AUTH_URL || c.req.url).origin;
  return c.json(clientMetadata(origin, c.env.DORKS_WEB_ORIGIN || origin), 200, { "cache-control": "public, max-age=3600" });
});

const P = "/v1/orgs/:orgId/api/mcp-servers";
customizeApi.get(P, session, member, async (c) => c.json(await listMcpServers(renv(c), org(c))));
customizeApi.put(`${P}/:name`, session, member, admin, async (c) => {
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") return fail(400, "invalid", "a JSON body is required");
  try {
    return c.json(await putMcpServer(renv(c), org(c), c.req.param("name")!, body, c.get("userId")));
  } catch (e) {
    return handled(e);
  }
});
customizeApi.delete(`${P}/:name`, session, member, admin, async (c) => {
  if (!(await deleteMcpServer(renv(c), org(c), c.req.param("name")!))) return fail(404, "not_found", "No such server");
  return c.json({});
});
// OAuth sign-in for a remote server (src/runtime/mcpOAuth.ts), owners and admins only: {base?} -> {url}, the authorization URL to
// open in a browser. apps/server's `base` (where the browser reaches it) is not needed: the callback is always on this Worker.
customizeApi.post(`${P}/:name/oauth`, session, member, admin, async (c) => {
  try {
    return c.json(await startMcpSignIn(renv(c), org(c), c.req.param("name")!, callbackUri(renv(c), c.req.url)));
  } catch (e) {
    return handled(e);
  }
});
customizeApi.delete(`${P}/:name/oauth`, session, member, admin, async (c) => {
  try {
    await signOutMcp(renv(c), org(c), c.req.param("name")!);
    return c.json({});
  } catch (e) {
    return handled(e);
  }
});
// Where a server's sign-in sends the browser back. No session: the single-use, random `state` from an owner's own sign-in request is
// the capability (its row in D1 names the org and the server).
customizeApi.get(CALLBACK_PATH, async (c) => {
  const r = await finishMcpSignIn(renv(c), c.req.query());
  return c.html(callbackPage(r), r.ok ? 200 : 400, { "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'", "referrer-policy": "no-referrer" });
});

// Skills (src/runtime/skills.ts): installed once from GitHub, shared by every session of the org.
const skillError = (e: unknown) => {
  if (e instanceof SkillError) return fail(e.status as 400, e.code, e.message);
  throw e;
};
const K = "/v1/orgs/:orgId/api/skills";
customizeApi.use(`${K}/*`, async (c, next) => (useGitHosts(renv(c)), next()));
customizeApi.use(K, async (c, next) => (useGitHosts(renv(c)), next()));
customizeApi.get(K, session, member, async (c) => c.json(await listSkills(renv(c), org(c))));
customizeApi.post(`${K}/resolve`, session, member, admin, async (c) => {
  const b = (await c.req.json().catch(() => ({}))) as { source?: unknown };
  return resolveSkills(renv(c), org(c), b.source).then((v) => c.json(v), skillError);
});
customizeApi.post(K, session, member, admin, async (c) => {
  const b = (await c.req.json().catch(() => ({}))) as { source?: unknown; skills?: unknown };
  return installSkills(renv(c), org(c), b).then((v) => c.json(v), skillError);
});
customizeApi.post(`${K}/:name/update`, session, member, admin, async (c) => updateSkill(renv(c), org(c), c.req.param("name")!).then((v) => c.json(v), skillError));
customizeApi.delete(`${K}/:name`, session, member, admin, async (c) => {
  if (!(await deleteSkill(renv(c), org(c), c.req.param("name")!))) return fail(404, "not_found", "No such skill");
  return c.json({});
});

// Shared variables (apps/server's /api/secrets, Customize > Variables): environment variables every session of the org gets
// (configure's env), stored as org secrets. Owners and admins only, as on a team server (services/team.ts ADMIN rules): names
// listed, values never read back. The runtime's own secrets (the Claude token, a Teams org's Boat key, organization and snapshot)
// are settings, not variables: they are not listed here and cannot be set or deleted through this path (/runtime/secrets).
export const NOT_VARIABLES = new Set<string>([...RUNTIME_SECRETS, "GITHUB_TOKEN"]);

const V = "/v1/orgs/:orgId/api/secrets";
customizeApi.get(V, session, member, admin, async (c) => {
  try {
    return c.json((await secretNames(renv(c), org(c))).map((s) => s.name).filter((n) => !NOT_VARIABLES.has(n)));
  } catch (e) {
    return handled(e);
  }
});
customizeApi.put(`${V}/:name`, session, member, admin, async (c) => {
  const name = c.req.param("name")!;
  if (!SECRET_NAME.test(name)) return fail(400, "invalid", "bad secret name");
  if (NOT_VARIABLES.has(name)) return fail(400, "invalid", `${name} is a setting of the team, not a variable`);
  const body = (await c.req.json().catch(() => null)) as { value?: unknown } | null;
  const value = body?.value;
  if (typeof value !== "string" || new TextEncoder().encode(value).length > MAX_SECRET_BYTES) return fail(400, "invalid", "secret value too large");
  try {
    await setSecret(renv(c), org(c), name, value, c.get("userId"));
  } catch (e) {
    return handled(e);
  }
  await publishSettings(renv(c), org(c));
  return c.json({});
});
customizeApi.delete(`${V}/:name`, session, member, admin, async (c) => {
  const name = c.req.param("name")!;
  if (NOT_VARIABLES.has(name)) return fail(400, "invalid", `${name} is a setting of the team, not a variable`);
  // As apps/server: deleting a name that is not there is not an error.
  if (await deleteSecret(renv(c), org(c), name)) await publishSettings(renv(c), org(c));
  return c.json({});
});
