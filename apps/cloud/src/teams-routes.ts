import { Hono } from "hono";
import { entitlementsFor, isPaidPlan, paidSubscriptionBindings, paidSubscriptionFilter, planForSubscription } from "./entitlements";
import { macRelay } from "./relay";
import { session, type AppEnv } from "./session";
import { orgRole } from "./teams";
import { fail } from "./util";

// Routes live apart from src/teams.ts (Better Auth configuration, loaded by src/auth.ts) so nothing src/auth.ts
// imports needs src/session.ts, which imports src/auth.ts: route modules are imported by src/index.ts only.

export const teams = new Hono<AppEnv>();

/**
 * The org switcher: the orgs the user belongs to, personal first, with their role and plan, and each org's servers
 * (kind mac|hosted, online). `runtime` is always "cloud": every org runs on this Worker, on either plan; a Mac is a machine its
 * sessions can use (local access, local sessions), not a runtime. Create an org with
 * POST /api/auth/organization/create (the creator is its owner).
 */
teams.get("/orgs", session, async (c) => {
  const userId = c.get("userId");
  // Read membership, plans and servers in one D1 round trip. The switcher only needs to know if a paid plan is active.
  const [orgRows, serverRows] = await c.env.DB.batch([
    c.env.DB.prepare(
      `select o.id, o.name, o.slug, o.logo, o."personalUserId" is not null as personal, m.role,
       exists(select 1 from "subscription" where "referenceId" = o.id and ${paidSubscriptionFilter}) as subscribed
     from "member" m join "organization" o on o.id = m."organizationId"
     where m."userId" = ? order by personal desc, o."createdAt"`,
    ).bind(...paidSubscriptionBindings, userId),
    c.env.DB.prepare(
      `select m.id, m.name, m.kind, m.org_id, m.last_seen_at from macs m
     join "member" mem on mem."organizationId" = m.org_id and mem."userId" = ?
     where m.revoked_at is null order by m.created_at`,
    ).bind(userId),
  ]);
  const results = orgRows!.results as { id: string; name: string; slug: string; logo: string | null; personal: number; role: string; subscribed: number }[];
  const servers = serverRows!.results as { id: string; name: string; kind: string; org_id: string; last_seen_at: number | null }[];
  const active = c.get("activeOrgId");
  const listed = await Promise.all(
    servers.map(async (s) => ({
      orgId: s.org_id,
      server: { macId: s.id, name: s.name, kind: s.kind, online: await macRelay(c.env, s.id).online(), lastSeenAt: s.last_seen_at },
    })),
  );
  return c.json(
    results.map((o) => {
      const plan = planForSubscription(c.env, !!o.subscribed);
      const own = listed.filter((s) => s.orgId === o.id).map((s) => s.server);
      const cloudAvailable = isPaidPlan(plan) || o.role.split(",").some((role) => role.trim() === "owner");
      return {
        id: o.id,
        name: o.name,
        slug: o.slug,
        logo: o.logo,
        personal: !!o.personal,
        role: o.role,
        active: o.id === active,
        plan,
        runtime: "cloud",
        cloudAvailable,
        servers: cloudAvailable ? own : [],
      };
    }),
  );
});

teams.get("/orgs/:orgId/entitlements", session, async (c) => {
  const orgId = c.req.param("orgId");
  if (!(await orgRole(c.env.DB, orgId, c.get("userId")))) return fail(404, "not_found", "No such organization");
  return c.json(await entitlementsFor(c.env, orgId));
});
