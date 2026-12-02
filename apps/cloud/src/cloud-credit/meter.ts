import type { CreditAccount } from "./accounts";
import { Boat } from "./boat";

// Cloud credit minutes. A cloud org's sandboxes run on Dorks' Boat account through a key scoped to the org's own Boat
// environment, so everything that key created is the org's. Each sweep reads Boat's own meter for those sandboxes
// (GET /sandboxes/:id/usage: billable seconds with the size multiplier applied, so a minute is a `default`-machine minute),
// adds the seconds since the last sweep, and turns whole minutes into a cloud_usage row. A session's box is not billed until its
// bridge has reached the Worker (runtime_sessions.bridge_connected_at, set on the box's first contact and cleared for each new box):
// a box that never comes up is our failure, not the org's time, so its minutes (up to the 10-minute watchdog that pauses it) are
// skipped, not deferred. Build, sign-in and other sandboxes have no session and are billed from creation. Rows are an outbox: billing's
// recordUsage gets each one with its id as the idempotency key until it is accepted, so a billing outage delays minutes but
// never loses them.

const LOCK_MS = 120_000;

export type Metered = { minutes: number; running: { id: string; multiplier: number; firstSeenAt: number }[] };

/** Meters one org's sandboxes up to now. Safe to call concurrently: a lock on the account lets one run at a time. */
export async function meter(env: Env, account: CreditAccount, until = Date.now()): Promise<Metered | null> {
  const lock = await env.DB.prepare("update cloud_credit_accounts set meter_lock = ? where org_id = ? and (meter_lock is null or meter_lock < ?)")
    .bind(until, account.org_id, until - LOCK_MS)
    .run();
  if (lock.meta.changes !== 1) return null;
  try {
    return await meterLocked(env, account, until);
  } finally {
    await env.DB.prepare("update cloud_credit_accounts set meter_lock = null where org_id = ?").bind(account.org_id).run();
  }
}

async function meterLocked(env: Env, account: CreditAccount, until: number): Promise<Metered> {
  const boat = new Boat(env);
  const org = account.org_id;
  const created = account.boat_key_id ? await boat.keySandboxes(account.boat_key_id) : [];
  if (created.length)
    await env.DB.batch(
      created.map((id) => env.DB.prepare("insert into cloud_sandboxes (sandbox_id, org_id, first_seen_at) values (?, ?, ?) on conflict (sandbox_id) do nothing").bind(id, org, until)),
    );
  const { results: live } = await env.DB.prepare(
    `select c.sandbox_id, c.metered_until, c.first_seen_at,
       exists (select 1 from runtime_sessions s where s.box_id = c.sandbox_id and s.bridge_connected_at is null) as unconnected,
       (select max(s.bridge_connected_at) from runtime_sessions s where s.box_id = c.sandbox_id) as connected_at
     from cloud_sandboxes c where c.org_id = ? and c.gone_at is null`,
  )
    .bind(org)
    .all<{ sandbox_id: string; metered_until: number | null; first_seen_at: number; unconnected: number; connected_at: number | null }>();

  let seconds = 0;
  const running: Metered["running"] = [];
  const updates: D1PreparedStatement[] = [];
  let windowStart = until;
  for (const s of live) {
    // Never metered: from its creation (Boat's default `since`), so time before the first sweep counts too. A session's box is
    // billed from its bridge's first contact at the earliest: the boot before it, even inside the window it connected in, is free.
    const since = Math.max(s.metered_until ?? 0, s.connected_at ?? 0);
    windowStart = Math.min(windowStart, since || s.first_seen_at);
    const usage = await boat.sandboxUsage(s.sandbox_id, since, until);
    if (!usage) {
      // Deleted since the last sweep: Boat's usage answers 404 (seen live), so its last stretch, at most one sweep, is lost.
      updates.push(env.DB.prepare("update cloud_sandboxes set gone_at = ? where sandbox_id = ?").bind(until, s.sandbox_id));
      continue;
    }
    // Still starting, or never started: the window is passed over (metered_until moves on), so it is never billed later either.
    if (!s.unconnected) seconds += Math.max(0, Math.round(usage.seconds));
    if (usage.running) running.push({ id: s.sandbox_id, multiplier: usage.billingMultiplier ?? 1, firstSeenAt: s.first_seen_at });
    updates.push(env.DB.prepare("update cloud_sandboxes set metered_until = ? where sandbox_id = ?").bind(until, s.sandbox_id));
  }

  const carried = (await env.DB.prepare("select carry_seconds from cloud_credit_accounts where org_id = ?").bind(org).first<{ carry_seconds: number }>())?.carry_seconds ?? 0;
  const total = carried + seconds;
  const minutes = Math.floor(total / 60);
  updates.push(env.DB.prepare("update cloud_credit_accounts set carry_seconds = ? where org_id = ?").bind(total - minutes * 60, org));
  if (minutes > 0)
    updates.push(
      env.DB.prepare("insert into cloud_usage (id, org_id, window_start, window_end, seconds, minutes, created_at) values (?, ?, ?, ?, ?, ?, ?)").bind(
        `boat:${org}:${until}`,
        org,
        windowStart,
        until,
        minutes * 60,
        minutes,
        until,
      ),
    );
  // One transaction: the sandboxes' progress, the carry and the new minutes move together, so nothing counts twice.
  await env.DB.batch(updates);
  await flush(env, org);
  return { minutes, running };
}

/**
 * Marks metered minutes as handled. Dorks Cloud is retired, so nothing bills them any more: a sweep only meters what an org still had
 * running on Dorks' account until its key is revoked (src/cloud-credit/sweep.ts).
 */
export async function flush(env: Env, orgId?: string) {
  await env.DB.prepare(`update cloud_usage set reported_at = ? where reported_at is null ${orgId ? "and org_id = ?" : ""}`)
    .bind(Date.now(), ...(orgId ? [orgId] : []))
    .run();
}
