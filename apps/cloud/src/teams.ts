import { APIError } from "better-auth/api";
import { createAccessControl } from "better-auth/plugins/access";
import type { JwtOptions } from "better-auth/plugins";
import { adminAc, defaultStatements, memberAc, ownerAc } from "better-auth/plugins/organization/access";
import type { OrganizationOptions } from "better-auth/plugins/organization";
import { getAuth } from "./auth";
import { sendInvitation } from "./email";
import { entitlementsFor, isPaidPlan, planForOrg } from "./entitlements";
import { revokeMac } from "./relay";
import { deleteOrgAutomations } from "./automations/store";
import { ensurePersonalOrg } from "./personal-org";
import type { SessionUser } from "./session";
import { roleCache } from "./util";
import { realtimeFromEnv, type RealtimeEnv } from "./realtime/index.ts";
import { deleteOrgRuntime } from "./runtime/cleanup";
import { deleteMemberVault } from "./runtime/vault";

/**
 * Teams are Better Auth organizations. Every user owns a personal one (created on sign-up, marked by
 * `personalUserId`); a team is any other org. Servers (Macs, hosted servers) belong to an org. Clients manage teams through
 * Better Auth's own endpoints under /api/auth/organization/*; this module adds the roles, the member limit, the
 * invitation email and the actor JWT; src/teams-routes.ts has the few /v1 routes Better Auth has no equivalent for.
 */

// --- Roles ---

const statement = { ...defaultStatements, server: ["use", "manage"], billing: ["manage"] } as const;
export const ac = createAccessControl(statement);
/** member: use the org's servers. admin: also manage members, invitations and servers. owner: also billing and deleting the org. */
export const roles = {
  owner: ac.newRole({ ...ownerAc.statements, server: ["use", "manage"], billing: ["manage"] }),
  admin: ac.newRole({ ...adminAc.statements, server: ["use", "manage"] }),
  member: ac.newRole({ ...memberAc.statements, server: ["use"] }),
};
type Permissions = { [K in keyof typeof statement]?: (typeof statement)[K][number][] };

/** Whether a member's role (Better Auth stores several as "admin,member") grants every permission asked for. */
export const can = (role: string | null | undefined, permissions: Permissions) => !!role && role.split(",").some((r) => roles[r.trim() as keyof typeof roles]?.authorize(permissions).success);

/** The user's role in the org, null when not a member. */
/** A member's role in the org, null for a non-member. Kept per isolate (roleCache in src/util.ts). */
export async function orgRole(db: D1Database, orgId: string, userId: string) {
  const key = `${orgId}|${userId}`;
  const hit = roleCache.get(key);
  if (hit) return hit;
  const row = await db.prepare('select role from "member" where "organizationId" = ? and "userId" = ?').bind(orgId, userId).first<{ role: string }>();
  if (row?.role) roleCache.set(key, row.role);
  return row?.role ?? null;
}

/** An unsubscribed org retains its members so upgrading can restore access. Only owners can use its workspaces in the meantime. */
export async function workspaceRole(env: Env, orgId: string, userId: string) {
  const role = await orgRole(env.DB, orgId, userId);
  if (!role || role.split(",").some((r) => r.trim() === "owner")) return role;
  return isPaidPlan(await planForOrg(env, orgId)) ? role : null;
}

// --- Better Auth configuration (used by src/auth.ts) ---

export const organizationOptions = (env: Env): OrganizationOptions => ({
  ac,
  roles,
  creatorRole: "owner",
  organizationLimit: 20,
  invitationExpiresIn: 7 * 24 * 3600,
  cancelPendingInvitationsOnReInvite: true,
  // The fair-use member cap, checked again when an invitation is accepted (and on server-side addMember).
  membershipLimit: async (_user, organization) => (await entitlementsFor(env, organization.id)).memberLimit,
  schema: {
    organization: {
      additionalFields: {
        // The user whose personal org this is; null for a team. Set by the server only.
        personalUserId: { type: "string", required: false, input: false },
      },
    },
  },
  sendInvitationEmail: async ({ id, role, email, organization, inviter }) => {
    await sendInvitation(env, { id, email, role, orgName: organization.name, inviterName: inviter.user.name || inviter.user.email });
  },
  organizationHooks: {
    // Members plus open invitations may not pass the plan's member limit, so a sent invitation can always be accepted.
    beforeCreateInvitation: async ({ organization }) => {
      const { plan, memberLimit, members } = await entitlementsFor(env, organization.id);
      const pending = await env.DB.prepare('select count(*) as n from "invitation" where "organizationId" = ? and status = \'pending\' and "expiresAt" > ?')
        .bind(organization.id, new Date().toISOString())
        .first<{ n: number }>();
      if (members + (pending?.n ?? 0) >= memberLimit)
        throw new APIError("FORBIDDEN", {
          code: "MEMBER_LIMIT_REACHED",
          message: (organization as { personalUserId?: string | null }).personalUserId
            ? "Your personal workspace is for you alone. Create a team to invite members."
            : plan === "local"
              ? "Dorks Free is for one person. Upgrade to Dorks Teams to invite members."
              : `This team has reached the fair-use limit of ${memberLimit} members (open invitations count). Contact us if you need more.`,
        });
    },
    // A member who leaves or is removed takes their personal vault items with them, and the sessions that used one lose it.
    afterRemoveMember: async ({ member, organization }) => {
      await deleteMemberVault(env, organization.id, member.userId);
    },
    beforeDeleteOrganization: async ({ organization }) => {
      if ((organization as { personalUserId?: string | null }).personalUserId)
        throw new APIError("BAD_REQUEST", { code: "PERSONAL_ORGANIZATION", message: "A personal organization cannot be deleted" });
      // Close the org's server sockets; the rows go with the org (on delete cascade).
      const { results } = await env.DB.prepare("select id from macs where org_id = ? and revoked_at is null").bind(organization.id).all<{ id: string }>();
      await Promise.all(results.map((m) => revokeMac(env, m.id)));
    },
    // The org's s2 resources (docs/realtime.md): revoke its tokens, delete its session, feed and presence streams. After the
    // delete, so an s2 outage never blocks it; a failure is logged (tokens expire within the hour, streams stay until retried).
    afterDeleteOrganization: async ({ organization }) => {
      // Automations are keyed by org id without a foreign key (like the runtime's rows): they go with the org.
      await deleteOrgAutomations(env as never, organization.id);
      // Its runtime (src/runtime/cleanup.ts): every session destroyed (boxes included) by the usual jobs, then its secrets.
      try {
        const sessions = await deleteOrgRuntime(env, organization.id);
        if (sessions) console.log("runtime: org deleted, destroying its sessions", organization.id, { sessions });
      } catch (e) {
        console.error("runtime: could not start the org's cleanup", organization.id, e instanceof Error ? e.message : e);
      }
      const rt = realtimeFromEnv(env as RealtimeEnv);
      if (!rt) return;
      try {
        const { revoked, streams } = await rt.deleteOrg(organization.id);
        console.log("realtime: org deleted", organization.id, { revoked, streams });
      } catch (e) {
        console.error("realtime: could not delete the org's s2 streams", organization.id, e instanceof Error ? e.message : e);
      }
    },
  },
});

/** Personal org on sign-up; a new session starts with it active (the client can switch with organization/set-active). */
export const teamsDatabaseHooks = (env: Env) => ({
  user: {
    create: {
      after: async (user: { id: string }) => {
        await ensurePersonalOrg(env, user.id);
      },
    },
  },
  session: {
    create: {
      before: async (s: { userId: string; activeOrganizationId?: string | null } & Record<string, unknown>) => {
        if (s.activeOrganizationId) return;
        return { data: { ...s, activeOrganizationId: await ensurePersonalOrg(env, s.userId) } };
      },
    },
  },
});

/** EdDSA keys (JWKS at /api/auth/jwks); a token is for one org. GET /api/auth/token issues one for the session's active org. */
export const jwtOptions = (env: Env): JwtOptions => ({
  jwks: { keyPairConfig: { alg: "EdDSA", crv: "Ed25519" } },
  jwt: {
    issuer: env.BETTER_AUTH_URL,
    audience: env.BETTER_AUTH_URL,
    expirationTime: "10m",
    definePayload: async ({ user, session }) => {
      const orgId = (session.activeOrganizationId as string | null | undefined) ?? (await ensurePersonalOrg(env, user.id));
      const claims = await actorClaims(env, user, orgId);
      if (!claims) throw new APIError("FORBIDDEN", { message: "Not a member of the active organization" });
      return claims;
    },
  },
  // No JWT on every get-session: the relay calls it per request. A client that wants one asks GET /api/auth/token.
  disableSettingJwtHeader: true,
});

// --- The actor JWT ---

export type ActorClaims = { sub: string; name: string; email: string; org: string; role: string; plan: string };

async function actorClaims(env: Env, user: SessionUser, orgId: string, role?: string | null): Promise<ActorClaims | null> {
  role ??= await orgRole(env.DB, orgId, user.id);
  if (!role) return null;
  const { plan } = await entitlementsFor(env, orgId);
  return { sub: user.id, name: user.name, email: user.email, org: orgId, role, plan };
}

const REUSE_MS = 60_000;
const minted = new Map<string, { token: string; expiresAt: number; at: number }>();

/**
 * A signed JWT naming the user, the org and their role in it: what a team server trusts, on the relay path
 * (header x-dorks-actor on every relayed request). Reused for a minute per user and org so a burst of relayed
 * requests signs once; a role change shows within that minute. Removal takes effect at once, since the relay checks
 * membership per request.
 */
export async function actorToken(env: Env, user: SessionUser, orgId: string, role?: string | null) {
  const key = `${user.id}:${orgId}:${role ?? ""}`;
  const hit = minted.get(key);
  if (hit && Date.now() - hit.at < REUSE_MS) return hit;
  const claims = await actorClaims(env, user, orgId, role);
  if (!claims) return null;
  const { token } = await getAuth(env).api.signJWT({ body: { payload: { ...claims, iat: Math.floor(Date.now() / 1000) } } });
  const { exp } = JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))) as { exp: number };
  const entry = { token, expiresAt: exp * 1000, at: Date.now() };
  if (minted.size > 1000) minted.clear();
  minted.set(key, entry);
  return entry;
}
