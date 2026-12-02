import { entitlementsFor, exhausted, sandboxBudget, type SandboxBudget } from "../entitlements";
import { Boat, READY_STATES } from "./boat";
import type { Metered } from "./meter";

// Cloud credit limits on Dorks' Boat account. How many minutes are left (the allowance, then overage up to the owner's cap)
// is billing's: sandboxBudget in src/entitlements.ts. This file adds what only the Boat side can do, in two layers:
// - the grant: the Worker's session code calls grantSandbox before it creates or resumes a sandbox with the cloud credit key, and
//   is refused with billing's code and message, or `limit` past maxConcurrentSandboxes;
// - the backstop: every sweep stops all of the org's sandboxes on our account once the minutes left would not cover the next
//   two sweeps, and stops the newest ones past the concurrency limit. A caller that skipped the grant still cannot run more
//   than about a minute past the budget.

/** Minutes the sweep keeps in hand: two sweep intervals of everything running, at its size multiplier. */
const headroom = (running: Metered["running"]) => running.reduce((sum, r) => sum + 2 * r.multiplier, 0);

/** Starting one more sandbox needs more than this many minutes left. */
const GRANT_MIN_MINUTES = 2;

export type Refusal = { status: number; code: string; message: string };

const refusal = (b: Extract<SandboxBudget, { allowed: false }>): Refusal =>
  b.code === "no_plan" ? { status: 403, code: "forbidden", message: b.message } : { status: 402, code: b.code, message: b.message };

/** The backstop, after a meter pass. Answers what it stopped and why. */
export async function enforce(env: Env, orgId: string, metered: Metered) {
  if (!metered.running.length) return { stopped: [] as string[], reason: null as string | null };
  const budget = await sandboxBudget(env, orgId);
  const boat = new Boat(env);
  if (!budget.allowed || budget.remainingMinutes <= headroom(metered.running)) {
    for (const r of metered.running) await boat.stopSandbox(r.id).catch((e) => console.error("credit stop", r.id, e));
    return { stopped: metered.running.map((r) => r.id), reason: budget.allowed ? "budget_low" : budget.code };
  }
  const extra = metered.running.length - budget.maxConcurrentSandboxes;
  if (extra > 0) {
    // The newest first; sandboxes first seen in the same sweep in a fixed (id) order.
    const newest = [...metered.running].sort((a, b) => b.firstSeenAt - a.firstSeenAt || b.id.localeCompare(a.id)).slice(0, extra);
    for (const r of newest) await boat.stopSandbox(r.id).catch((e) => console.error("credit stop", r.id, e));
    return { stopped: newest.map((r) => r.id), reason: "limit" };
  }
  return { stopped: [], reason: null };
}

export type Grant = { ok: true; remainingMinutes: number } | ({ ok: false } & Refusal);

/**
 * The grant: may the org start (create or resume) one more sandbox on Dorks' Boat account now? `sandboxId` is the one being
 * resumed, if any (it does not count against the limit when already running). Call it before every create or resume with
 * the cloud credit key; on a refusal, show `message` (it says what to do: overage, a higher cap, or the org's own Boat key).
 */
export async function grantSandbox(env: Env, orgId: string, sandboxId: string | null = null): Promise<Grant> {
  const answer = await decide(env, orgId, sandboxId);
  return "code" in answer ? { ok: false, ...answer } : { ok: true, ...answer };
}

async function decide(env: Env, orgId: string, sandboxId: string | null): Promise<Refusal | { remainingMinutes: number }> {
  const budget = await sandboxBudget(env, orgId);
  if (!budget.allowed) return refusal(budget);
  if (budget.remainingMinutes <= GRANT_MIN_MINUTES) {
    // Billing still allows a minute or two; not enough to start something new. Same codes and words as sandboxBudget.
    const { code, message } = exhausted(await entitlementsFor(env, orgId));
    return { status: 402, code, message };
  }
  const boat = new Boat(env);
  // Count from Boat itself, not only from the sweep's ledger: sandboxes created since the last sweep are not in
  // cloud_sandboxes yet, and a burst of creates must not pass the limit before the next sweep.
  const { results } = await env.DB.prepare("select sandbox_id from cloud_sandboxes where org_id = ? and gone_at is null").bind(orgId).all<{ sandbox_id: string }>();
  const account = await env.DB.prepare("select boat_key_id from cloud_credit_accounts where org_id = ?").bind(orgId).first<{ boat_key_id: string | null }>();
  const created = account?.boat_key_id ? await boat.keySandboxes(account.boat_key_id) : [];
  let running = 0;
  for (const sandbox_id of new Set([...results.map((r) => r.sandbox_id), ...created])) {
    if (sandbox_id === sandboxId) continue;
    const s = await boat.getSandbox(sandbox_id);
    if (s && (READY_STATES.has(s.state) || ["provisioning", "provisioned", "cloning", "init"].includes(s.state))) running++;
  }
  if (running >= budget.maxConcurrentSandboxes)
    return {
      status: 429,
      code: "limit",
      message: `At most ${budget.maxConcurrentSandboxes} sandboxes run at once on cloud credit; stop one, or use your own Boat key`,
    };
  return { remainingMinutes: budget.remainingMinutes };
}
