// A member's primary dork (handlemotion/dorks docs/modes.md, "Primary dork", migration 0063): home opens its thread, and it alone
// messages first. One per member and workspace, at most MAX_SPECIALIST_DORKS more (packages/shared modes.ts).
import { MAX_DORKS } from "@dorks/shared";
import type { RuntimeEnv } from "./env";

/** A live top-level dork the member started: the ones that count toward the cap and can be primary. */
export const OWN_DORKS = "org_id = ? and created_by = ? and mode = 'nerd' and parent_id is null and archived = 0 and deleting = 0";

/**
 * The member's primary dork id, or null when they have no live dork. The stored one while it is live; else (first run, or the
 * primary was archived or deleted) their oldest live dork, which is stored as the new primary.
 */
export async function primaryDorkId(env: RuntimeEnv, orgId: string, userId: string): Promise<string | null> {
  const stored = await env.DB.prepare(
    `select p.dork_id as id from member_primary_dorks p join runtime_sessions s on s.id = p.dork_id
     where p.org_id = ? and p.user_id = ? and s.org_id = p.org_id and s.archived = 0 and s.deleting = 0`,
  )
    .bind(orgId, userId)
    .first<{ id: string }>();
  if (stored) return stored.id;
  const oldest = await env.DB.prepare(`select id from runtime_sessions where ${OWN_DORKS} order by created_at, id limit 1`).bind(orgId, userId).first<{ id: string }>();
  if (!oldest) return null;
  await setPrimaryDork(env, orgId, userId, oldest.id);
  return oldest.id;
}

export async function setPrimaryDork(env: RuntimeEnv, orgId: string, userId: string, dorkId: string) {
  await env.DB.prepare(
    "insert into member_primary_dorks (org_id, user_id, dork_id, updated_at) values (?, ?, ?, ?) on conflict (org_id, user_id) do update set dork_id = excluded.dork_id, updated_at = excluded.updated_at",
  )
    .bind(orgId, userId, dorkId, Date.now())
    .run();
}

/** Whether the member may start another dork: a primary and at most MAX_SPECIALIST_DORKS live ones. */
export async function roomForDork(env: RuntimeEnv, orgId: string, userId: string): Promise<boolean> {
  const n = await env.DB.prepare(`select count(*) as n from runtime_sessions where ${OWN_DORKS}`).bind(orgId, userId).first<{ n: number }>();
  return (n?.n ?? 0) < MAX_DORKS;
}
