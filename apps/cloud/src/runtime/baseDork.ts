// Every member has at least one dork (docs/modes.md, "Base dork"): a member with none gets a base dork, named after a bird no dork in
// the org wears, with a random face. It is their primary (primaryDork.ts). It waits asleep with no box: the first message boots it,
// as it would wake any sleeping dork (packages/core machine.ts). Workers started without a dork (the old personal profile) move under
// it, so the sidebar never needs a profile with no dork. Idempotent: safe on every call, and two racing calls make one dork.
import { baseDorkName } from "@dorks/shared/dorkVoice";
import { DEFAULT_CLAUDE_MODEL } from "@dorks/shared/claudeModels";
import { realtimeFromEnv } from "../realtime/index.ts";
import type { RuntimeEnv } from "./env";
import { OWN_DORKS, primaryDorkId } from "./primaryDork";

/** A face seed as New dork makes one: short and URL-safe. */
const faceSeed = () => crypto.randomUUID().slice(0, 8);

/**
 * The member's primary dork, made first when they have no live dork. Then every top-level worker they started without a dork moves
 * under it. Returns its id and whether this call made it.
 */
export async function ensureBaseDork(env: RuntimeEnv, orgId: string, user: { id: string; name?: string | null }): Promise<{ id: string; created: boolean }> {
  let id = await primaryDorkId(env, orgId, user.id);
  let created = false;
  if (!id) {
    const { results } = await env.DB.prepare("select title from runtime_sessions where org_id = ? and mode = 'nerd' and deleting = 0").bind(orgId).all<{ title: string }>();
    const fresh = crypto.randomUUID();
    const now = Date.now();
    // Inserted only while the member still has no live dork, in one statement: of two racing calls, one makes it.
    const res = await env.DB.prepare(
      `insert into runtime_sessions (id, org_id, title, provider, mode, model, created_by, created_by_name, state, queued, created_at, last_activity_at, location, account_user_id, face_seed)
       select ?, ?, ?, 'claude', 'nerd', ?, ?, ?, 'sleeping', 0, ?, ?, 'cloud', ?, ?
       where not exists (select 1 from runtime_sessions where ${OWN_DORKS})`,
    )
      .bind(fresh, orgId, baseDorkName(results.map((r) => r.title)), DEFAULT_CLAUDE_MODEL, user.id, user.name || null, now, now, user.id, faceSeed(), orgId, user.id)
      .run();
    created = res.meta.changes === 1;
    if (created) await realtimeFromEnv(env)?.openSession(orgId, fresh);
    id = await primaryDorkId(env, orgId, user.id);
    if (!id) throw new Error("base dork: none after insert");
  }
  await adoptPersonalWorkers(env, orgId, user.id, id);
  return { id, created };
}

/** Moves the member's workers that have no dork (the old personal profile) under `dorkId`. Cheap when there are none. */
export async function adoptPersonalWorkers(env: RuntimeEnv, orgId: string, userId: string, dorkId: string): Promise<number> {
  const res = await env.DB.prepare("update runtime_sessions set parent_id = ?, version = version + 1 where org_id = ? and created_by = ? and parent_id is null and mode != 'nerd' and deleting = 0")
    .bind(dorkId, orgId, userId)
    .run();
  return res.meta.changes ?? 0;
}

/**
 * Whether `row` is its owner's last live dork: it can be neither archived nor deleted. Only then: a worker, a dork already done or
 * being deleted, or one with no owner is never last, and any other live dork of the same owner lets it go.
 */
export async function isLastDork(
  env: RuntimeEnv,
  row: { id: string; org_id: string; mode: string; parent_id?: string | null; created_by?: string | null; archived: number | boolean; deleting?: number | boolean },
) {
  if (row.mode !== "nerd" || row.parent_id || row.archived || row.deleting || !row.created_by) return false;
  const other = await env.DB.prepare(`select 1 as x from runtime_sessions where ${OWN_DORKS} and id != ? limit 1`).bind(row.org_id, row.created_by, row.id).first();
  return !other;
}

export const LAST_DORK = "You need at least one dork, so your last one stays.";
