// Auto-resolve (handlemotion/dorks docs/crew.md, "Finished workers"): every dork's finished workers are archived for it, box and Pi dorks
// alike (both start workers as children, `parent_id`), so the owner's sidebar moves them to Done without anyone archiving them.
// A worker is finished when it is settled (idle, sleeping or failed, nothing queued, not waiting on the owner) and either every PR it
// opened is merged or closed, or it opened none and has been quiet for its owner's threshold: one setting per member for all their dorks
// (`member_settings.auto_resolve_hours`, migration 0074, Settings › General; default 24, 0 off), read for the member who started the dork.
// A PR still open keeps it. A worker resolved once and brought back by the owner is left alone. Runs from the 10-minute cron.
import type { RuntimeEnv } from "./env";
import type { PrStateName } from "./prState";

export const DEFAULT_AUTO_RESOLVE_HOURS = 24;
/** The longest threshold a member may set: a month. */
export const MAX_AUTO_RESOLVE_HOURS = 720;
/** Workers looked at per sweep; the rest wait for the next one. */
const BATCH = 200;
const SETTLED = new Set(["idle", "sleeping", "error"]);

export type ResolveReason = "pr_merged" | "pr_closed" | "idle";
export type ResolveCandidate = { state: string; queued: number; needs_you: string | null; last_activity_at: number; auto_resolved_at: number | null };

/** A member's threshold as stored (null or no row: the default); anything out of range reads as the default. */
export const autoResolveHours = (stored: number | null | undefined) =>
  typeof stored === "number" && Number.isInteger(stored) && stored >= 0 && stored <= MAX_AUTO_RESOLVE_HOURS ? stored : DEFAULT_AUTO_RESOLVE_HOURS;

/** What is wrong with a threshold sent (PUT /api/member-settings), or undefined when it can be stored. null: the default. */
export const autoResolveProblem = (hours: unknown) =>
  hours !== null && !(typeof hours === "number" && Number.isInteger(hours) && hours >= 0 && hours <= MAX_AUTO_RESOLVE_HOURS)
    ? `autoResolveHours must be a whole number from 0 to ${MAX_AUTO_RESOLVE_HOURS}`
    : undefined;

/** The member's threshold in hours (0: off), for every one of their dorks. */
export async function memberAutoResolveHours(env: Pick<RuntimeEnv, "DB">, userId: string): Promise<number> {
  const row = await env.DB.prepare("select auto_resolve_hours from member_settings where user_id = ?").bind(userId).first<{ auto_resolve_hours: number | null }>();
  return autoResolveHours(row?.auto_resolve_hours);
}

/** Stores the member's threshold (null: back to the default). Check it with autoResolveProblem first. */
export async function setMemberAutoResolveHours(env: Pick<RuntimeEnv, "DB">, userId: string, hours: number | null, now = Date.now()) {
  await env.DB.prepare("insert into member_settings (user_id, auto_resolve_hours, updated_at) values (?1, ?2, ?3) on conflict (user_id) do update set auto_resolve_hours = ?2, updated_at = ?3")
    .bind(userId, hours, now)
    .run();
}

/** Why a worker is finished now, or null. `prs`: the PRs it follows (`source` "auto": one it opened). `hours` 0: never. */
export function resolveReason(w: ResolveCandidate, prs: { state: PrStateName; source: string }[], hours: number, now: number): ResolveReason | null {
  if (hours <= 0 || w.auto_resolved_at != null) return null;
  if (!SETTLED.has(w.state) || w.queued || w.needs_you) return null;
  const own = prs.filter((p) => p.source === "auto");
  if (own.some((p) => p.state === "open")) return null;
  if (own.length) return own.some((p) => p.state === "merged") ? "pr_merged" : "pr_closed";
  return now - w.last_activity_at >= hours * 3_600_000 ? "idle" : null;
}

type Row = ResolveCandidate & { id: string; title: string; org_id: string; parent_id: string; member_hours: number | null };

/** Archives every dork's finished workers and logs each one. Returns what it resolved. */
export async function autoResolveSweep(env: RuntimeEnv, now = Date.now()): Promise<{ worker: string; dork: string; reason: ResolveReason }[]> {
  const { results } = await env.DB.prepare(
    `select w.id, w.title, w.org_id, w.parent_id, w.state, w.queued, w.needs_you, w.last_activity_at, w.auto_resolved_at, m.auto_resolve_hours as member_hours
     from runtime_sessions w join runtime_sessions d on d.id = w.parent_id
     left join member_settings m on m.user_id = d.created_by
     where d.mode = 'nerd' and d.deleting = 0 and d.archived = 0 and coalesce(m.auto_resolve_hours, ?) > 0
       and w.archived = 0 and w.deleting = 0 and w.auto_resolved_at is null and w.state in ('idle', 'sleeping', 'error')
     order by w.last_activity_at limit ?`,
  )
    .bind(DEFAULT_AUTO_RESOLVE_HOURS, BATCH)
    .all<Row>();
  if (!results.length) return [];
  // Loaded here: they bring in the Worker runtime, which the unit tests of resolveReason run without.
  const [{ dispatch }, { subscriptionsBySession }] = await Promise.all([import("./lifecycle"), import("./prStore")]);
  const subs = await subscriptionsBySession(
    env,
    results.map((r) => r.id),
  );
  const resolved: { worker: string; dork: string; reason: ResolveReason }[] = [];
  for (const w of results) {
    const reason = resolveReason(w, subs.get(w.id) ?? [], autoResolveHours(w.member_hours), now);
    if (!reason) continue;
    try {
      // Marked first: a sweep that runs again before the archive lands does not resolve it twice.
      const claimed = await env.DB.prepare("update runtime_sessions set auto_resolved_at = ? where id = ? and auto_resolved_at is null and archived = 0").bind(now, w.id).run();
      if (!claimed.meta.changes) continue;
      await dispatch(env, w.id, { t: "archive" });
      resolved.push({ worker: w.id, dork: w.parent_id, reason });
      console.log(JSON.stringify({ msg: "auto-resolve", org: w.org_id, dork: w.parent_id, worker: w.id, title: w.title, reason }));
    } catch (e) {
      console.error("auto-resolve: archive failed", w.id, e instanceof Error ? e.message : e);
    }
  }
  return resolved;
}
