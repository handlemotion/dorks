import { getAuth } from "./auth";

/**
 * Every user's personal org: found, created when missing, and the home of Macs paired before teams. Its own module
 * so src/session.ts and src/teams.ts do not import each other (with that cycle, the module loaded second saw the
 * other's exports undefined, and an import order that loaded session.ts first left /v1/orgs unregistered).
 */

export async function personalOrgId(db: D1Database, userId: string) {
  const row = await db.prepare('select id from "organization" where "personalUserId" = ?').bind(userId).first<{ id: string }>();
  return row?.id ?? null;
}

const randomHex = (bytes: number) => Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, "0")).join("");

/** The user's personal org, created if missing (sign-up, or a session that starts before the user hook ran). */
export async function ensurePersonalOrg(env: Env, userId: string) {
  const existing = await personalOrgId(env.DB, userId);
  if (existing) return existing;
  const { adapter } = await getAuth(env).$context;
  const now = new Date();
  let org: { id: string };
  try {
    org = await adapter.create<Record<string, unknown>, { id: string }>({
      model: "organization",
      data: { name: "Personal", slug: `personal-${randomHex(8)}`, personalUserId: userId, createdAt: now },
    });
  } catch (e) {
    // Lost a race to the other hook (unique personalUserId): use the winner's.
    const winner = await personalOrgId(env.DB, userId);
    if (winner) return winner;
    throw e;
  }
  await adapter.create({ model: "member", data: { organizationId: org.id, userId, role: "owner", createdAt: now } });
  return org.id;
}

/**
 * Heals rows the pre-teams code wrote while migration 0003 was already applied: a Mac paired then has org_id NULL.
 * It joins its pairing user's personal org (created if that user signed up meanwhile and has none). Idempotent.
 */
export async function adoptOrphanMacs(env: Env, userId: string) {
  const orgId = await ensurePersonalOrg(env, userId);
  await env.DB.prepare("update macs set org_id = ? where user_id = ? and org_id is null").bind(orgId, userId).run();
  return orgId;
}
