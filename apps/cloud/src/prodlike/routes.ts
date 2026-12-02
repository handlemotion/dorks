// Prod-like testing (docs/prod-like-testing.md): the org's data source and its setup, under the org's UI API.
//
// Setup (v1, src/prodlike/setup.ts). The org chooses where copies are kept; each build has its own production. Members read;
// owners and admins act.
//   GET    /v1/orgs/:orgId/api/prodlike/data                       the org's part: plan, where copies are kept, allowance, refresh
//   POST   /v1/orgs/:orgId/api/prodlike/data/neon/connect          {returnTo?} -> {url}: Neon's OAuth (503 not_configured without a client)
//   PUT    /v1/orgs/:orgId/api/prodlike/data/neon                  {apiKey}: the fallback while Dorks has no Neon OAuth client
//   GET    /v1/orgs/:orgId/api/prodlike/data/neon/projects         the Neon projects to pick a build's production from
//   GET    /v1/orgs/:orgId/api/prodlike/data/hosted/regions        where a hosted project can live
//   PUT    /v1/orgs/:orgId/api/prodlike/data/hosted                {region}: copies hosted by Dorks
//   PUT    /v1/orgs/:orgId/api/prodlike/data/refresh               {enabled, timezone?}: the nightly refresh of every build's copy
//   DELETE /v1/orgs/:orgId/api/prodlike/data                       delete every copy (409 while sessions still have branches)
//   GET    /v1/orgs/:orgId/api/prodlike/data/build/:buildId        a build's production: state, source host, copies, masking rules
//   PUT    /v1/orgs/:orgId/api/prodlike/data/build/:buildId/source {url, timezone?} (or own Neon {projectId}): sealed, copied, refresh on
//   PUT    /v1/orgs/:orgId/api/prodlike/data/build/:buildId/rules  {rules: [{schema, table, column, strategy}]}: the review; copies again
//   POST   /v1/orgs/:orgId/api/prodlike/data/build/:buildId/copies copy again now
//   DELETE /v1/orgs/:orgId/api/prodlike/data/build/:buildId        remove the build's production (409 while its sessions have branches)
//   GET    /v1/prodlike/neon/callback                              Neon's redirect: tokens sealed, back to returnTo
//
// The org's hand-set data source (v0, API only; a build's production takes precedence for its sessions):
//
//   GET    /v1/orgs/:orgId/api/data-source           members: the view (never the credential) or null
//   PUT    /v1/orgs/:orgId/api/data-source           owner/admin: {provider, config, credential?, envVar?, enabled?}
//   POST   /v1/orgs/:orgId/api/data-source/check     owner/admin: what a box would branch from, or the provider's error
//   DELETE /v1/orgs/:orgId/api/data-source           owner/admin: refused (409) while sessions still have branches
//   GET    /v1/orgs/:orgId/api/dorks/:id/data-branch members: the session's branch (state, ref, create time), never its URL
import { Hono, type Context } from "hono";
import { createMiddleware } from "hono/factory";
import { isPaidPlan, planForOrg } from "../entitlements";
import { session, type AppEnv } from "../session";
import { can, workspaceRole } from "../teams";
import { fail } from "../util";
import type { RuntimeEnv } from "../runtime/env";
import { getSession } from "../runtime/lifecycle";
import { SecretsUnavailable } from "../runtime/secrets";
import { ProviderError } from "./providers";
import { branchView, checkDataSource, dataSourceView, deleteDataSource, setDataSource } from "./store";
import { authorizeUrl, exchangeCode, oauthConfigured, safeReturnTo, takeState, CALLBACK_PATH, type ProdlikeEnv } from "./neonAuth";
import {
  buildProductionView,
  checkApiKey,
  chooseHosted,
  chooseSource,
  connect,
  hostedRegions,
  listProjects,
  PLAN_MESSAGE,
  queueCopy,
  removeBuildProduction,
  removeSetup,
  requirePlan,
  saveRules,
  setRefresh,
  setupView,
  SetupError,
} from "./setup";

type Env_ = AppEnv & { Variables: { role: string } };
export const prodlikeRoutes = new Hono<Env_>();
const renv = (c: Context<Env_>) => c.env as RuntimeEnv;

const member = createMiddleware<Env_>(async (c, next) => {
  const role = await workspaceRole(c.env, c.req.param("orgId")!, c.get("userId"));
  if (!role) return fail(404, "not_found", "No such team");
  c.set("role", role);
  await next();
});
const manager = createMiddleware<Env_>(async (c, next) => {
  if (!can(c.get("role"), { server: ["manage"] })) return fail(403, "forbidden", "Only an owner or admin of this team can change its data source");
  await next();
});

prodlikeRoutes.get("/v1/orgs/:orgId/api/data-source", session, member, async (c) => c.json({ dataSource: await dataSourceView(renv(c), c.req.param("orgId")!) }));

prodlikeRoutes.put("/v1/orgs/:orgId/api/data-source", session, member, manager, async (c) => {
  const orgId = c.req.param("orgId")!;
  if (!isPaidPlan(await planForOrg(c.env, orgId))) return fail(403, "plan_required", PLAN_MESSAGE);
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return fail(400, "invalid", "Expected a JSON body");
  try {
    return c.json({ dataSource: await setDataSource(renv(c), orgId, body, c.get("userId")) });
  } catch (e) {
    if (e instanceof ProviderError) return fail(400, "invalid", e.message);
    if (e instanceof SecretsUnavailable) return fail(503, "not_configured", "Org secrets are not configured on this server");
    throw e;
  }
});

prodlikeRoutes.post("/v1/orgs/:orgId/api/data-source/check", session, member, manager, async (c) => c.json(await checkDataSource(renv(c), c.req.param("orgId")!)));

prodlikeRoutes.delete("/v1/orgs/:orgId/api/data-source", session, member, manager, async (c) => {
  const r = await deleteDataSource(renv(c), c.req.param("orgId")!);
  if (r === "none") return fail(404, "not_found", "No data source");
  if (r !== "deleted") return fail(409, "conflict", `${r.busy} session(s) still have a database branch; it is deleted with each session`);
  return c.json({});
});

prodlikeRoutes.get("/v1/orgs/:orgId/api/dorks/:id/data-branch", session, member, async (c) => {
  const s = await getSession(renv(c), c.req.param("id")!);
  if (!s || s.org_id !== c.req.param("orgId") || s.deleting) return fail(404, "not_found", "No such session");
  return c.json({ branch: await branchView(renv(c), s.id) });
});

// ---------------------------------------------------------------- setup (v1)

const penv = (c: Context<Env_>) => c.env as ProdlikeEnv;
const orgOf = (c: Context<Env_>) => c.req.param("orgId")!;
const handle = (e: unknown) => {
  if (e instanceof SetupError) return fail(e.status, e.code, e.message);
  if (e instanceof ProviderError) return fail(502, "neon_error", e.message);
  if (e instanceof SecretsUnavailable) return fail(503, "not_configured", "Org secrets are not configured on this server");
  throw e;
};
const json = (c: Context<Env_>) => c.req.json<Record<string, unknown>>().catch(() => ({}) as Record<string, unknown>);
const sp = "/v1/orgs/:orgId/api/prodlike/data";

prodlikeRoutes.get(sp, session, member, async (c) => {
  try {
    return c.json(await setupView(penv(c), orgOf(c)));
  } catch (e) {
    return handle(e);
  }
});

prodlikeRoutes.post(`${sp}/neon/connect`, session, member, manager, async (c) => {
  try {
    await requirePlan(penv(c), orgOf(c));
    if (!oauthConfigured(penv(c))) return fail(503, "not_configured", "Neon sign-in is not available on this server yet: connect with an API key instead");
    const body = await json(c);
    return c.json({ url: await authorizeUrl(penv(c), orgOf(c), c.get("userId"), c.req.url, safeReturnTo(penv(c), body.returnTo)) });
  } catch (e) {
    return handle(e);
  }
});

prodlikeRoutes.put(`${sp}/neon`, session, member, manager, async (c) => {
  try {
    await requirePlan(penv(c), orgOf(c));
    const body = await json(c);
    await connect(penv(c), orgOf(c), { method: "api_key", apiKey: checkApiKey(body.apiKey) }, c.get("userId"));
    return c.json(await setupView(penv(c), orgOf(c)));
  } catch (e) {
    return handle(e);
  }
});

prodlikeRoutes.get(`${sp}/neon/projects`, session, member, manager, async (c) => {
  try {
    return c.json({ projects: await listProjects(penv(c), orgOf(c)) });
  } catch (e) {
    return handle(e);
  }
});

prodlikeRoutes.put(`${sp}/refresh`, session, member, manager, async (c) => {
  try {
    const body = await json(c);
    if (typeof body.enabled !== "boolean") return fail(400, "invalid", "enabled must be true or false");
    await setRefresh(penv(c), orgOf(c), body.enabled, typeof body.timezone === "string" ? body.timezone : "UTC");
    return c.json(await setupView(penv(c), orgOf(c)));
  } catch (e) {
    return handle(e);
  }
});

// The hosted Verification: Dorks runs the Neon project (one per org, in the region the owner picks).
prodlikeRoutes.get(`${sp}/hosted/regions`, session, member, async (c) => {
  try {
    return c.json({ regions: await hostedRegions(penv(c)) });
  } catch (e) {
    return handle(e);
  }
});

prodlikeRoutes.put(`${sp}/hosted`, session, member, manager, async (c) => {
  try {
    const body = await json(c);
    await chooseHosted(penv(c), orgOf(c), { region: body.region, by: c.get("userId") });
    return c.json(await setupView(penv(c), orgOf(c)));
  } catch (e) {
    return handle(e);
  }
});

// A build's production (its page, Verification).
const bp = `${sp}/build/:buildId`;
const buildOf = (c: Context<Env_>) => c.req.param("buildId")!;
const productionOf = async (c: Context<Env_>) => buildProductionView(penv(c), orgOf(c), buildOf(c));

prodlikeRoutes.get(bp, session, member, async (c) => {
  try {
    return c.json(await productionOf(c));
  } catch (e) {
    return handle(e);
  }
});

/** Production's read URL (the same secure flow as the session's form: sealed, never shown again, never to a box), or a Neon project. */
prodlikeRoutes.put(`${bp}/source`, session, member, manager, async (c) => {
  try {
    const copyId = await chooseSource(penv(c), orgOf(c), buildOf(c), await json(c), c.get("userId"));
    return c.json({ copyId, ...(await productionOf(c)) });
  } catch (e) {
    return handle(e);
  }
});

prodlikeRoutes.put(`${bp}/rules`, session, member, manager, async (c) => {
  try {
    const copyId = await saveRules(penv(c), orgOf(c), buildOf(c), (await json(c)).rules, c.get("userId"));
    return c.json({ copyId, ...(await productionOf(c)) });
  } catch (e) {
    return handle(e);
  }
});

prodlikeRoutes.post(`${bp}/copies`, session, member, manager, async (c) => {
  try {
    await productionOf(c); // 404 for another org's build
    const copyId = await queueCopy(penv(c), orgOf(c), buildOf(c), "manual", c.get("userId"));
    return c.json({ copyId, ...(await productionOf(c)) }, 202);
  } catch (e) {
    return handle(e);
  }
});

prodlikeRoutes.delete(bp, session, member, manager, async (c) => {
  try {
    await productionOf(c);
    await removeBuildProduction(penv(c), orgOf(c), buildOf(c));
    return c.json(await productionOf(c));
  } catch (e) {
    return handle(e);
  }
});

prodlikeRoutes.delete(sp, session, member, manager, async (c) => {
  try {
    await removeSetup(penv(c), orgOf(c));
    return c.json({});
  } catch (e) {
    return handle(e);
  }
});

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
const page = (status: number, title: string, text: string, link?: { href: string; open: boolean }) =>
  new Response(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc(title)}</title><body style="font:16px system-ui;max-width:32em;margin:4em auto;padding:0 1em"><h1 style="font-size:1.3em">${esc(title)}</h1><p>${esc(text)}</p>${
      link ? `<p><a href="${esc(link.href)}">Back to Dorks</a></p>${link.open ? `<script>location.href=${JSON.stringify(link.href).replaceAll("<", "\\u003c")}</script>` : ""}` : ""
    }</body>`,
    { status, headers: { "content-type": "text/html; charset=utf-8" } },
  );
const back = (to: string, result: "connected" | "error") => {
  const u = new URL(to);
  u.searchParams.set("neon", result);
  return u.href;
};

/** Neon's redirect after the owner allowed Dorks: ?code, state. The tokens are sealed; the owner goes back to where they started. */
prodlikeRoutes.get(CALLBACK_PATH, async (c) => {
  const env = c.env as ProdlikeEnv;
  const state = c.req.query("state");
  const who = state ? await takeState(env, state) : null;
  if (!who) return page(400, "This link has expired", "Open Settings › Verification in Dorks and connect Neon again.");
  const code = c.req.query("code");
  if (!code) {
    if (who.return_to) return c.redirect(back(who.return_to, "error"), 302);
    return page(400, "Neon was not connected", c.req.query("error_description") ?? "Neon did not grant access.");
  }
  try {
    const token = await exchangeCode(env, code, who.verifier, c.req.url);
    await connect(env, who.org_id, token, who.user_id);
  } catch (e) {
    console.error("prodlike neon callback", e instanceof Error ? e.message : e);
    if (who.return_to) return c.redirect(back(who.return_to, "error"), 302);
    return page(502, "Neon was not connected", e instanceof Error ? e.message : String(e));
  }
  if (!who.return_to) return page(200, "Neon is connected", "Go back to Dorks and pick each build's production on its page.");
  const to = back(who.return_to, "connected");
  return who.return_to.startsWith("dorks:") ? page(200, "Neon is connected", "Dorks didn’t open? Use the link below.", { href: to, open: true }) : c.redirect(to, 302);
});
