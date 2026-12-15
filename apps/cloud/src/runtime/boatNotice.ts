// When Boat ends the team's sign-in (boatAuth.ts: Boat answered invalid_grant), the owners and admins hear it at once instead of
// finding out from a worker that will not start: a push to their devices and a line in the team's primary dork's chat, with Boat's
// reason and the time, while Settings shows the same on the Boat row. Once someone connects Boat again (the callback in settings.ts),
// what failed for want of it is tried again without anyone resending it: workers that could not start or wake, and build runs that
// failed on it.
import type { RuntimeEnv } from "./env";

/** Owners and admins of the org: who can connect Boat again. */
export async function boatManagers(env: RuntimeEnv, orgId: string): Promise<string[]> {
  const { results } = await env.DB.prepare('select "userId" as id, role from "member" where "organizationId" = ?').bind(orgId).all<{ id: string; role: string }>();
  return results.filter((m) => m.role.split(",").some((r) => r.trim() === "owner" || r.trim() === "admin")).map((m) => m.id);
}

const when = (at: number) => new Date(at).toISOString().slice(0, 16).replace("T", " ") + " UTC";
/** What the owner reads: what happened, when, Boat's words, and what to do. */
export const revokedText = (reason: string, at: number) =>
  `Boat ended Dorks' sign-in at ${when(at)} (${reason.replace(/: connect Boat again$/, "")}). Workers cannot start until an owner or admin reconnects Boat in Settings › General.`;

/** Tells the owners and admins that Boat refused the team's sign-in. Best effort, each part on its own. */
export async function noticeBoatRevoked(env: RuntimeEnv, orgId: string, reason: string, connectedBy: string | null, at = Date.now()) {
  const text = revokedText(reason, at);
  const { primaryDork } = await import("../automations/store");
  const dork = await primaryDork(env, orgId).catch(() => null);
  const managers = await boatManagers(env, orgId).catch(() => (connectedBy ? [connectedBy] : []));
  const { pushNotice } = await import("./push");
  await Promise.allSettled([
    pushNotice(env, connectedBy && !managers.includes(connectedBy) ? [...managers, connectedBy] : managers, {
      title: "Boat disconnected",
      body: "Reconnect Boat in Settings so your workers can start again.",
      threadId: `boat-${orgId}`,
      data: { url: "dorks://settings", orgId, dorkId: dork ?? "" },
    }).catch((e) => console.error("boat oauth notice: push", e instanceof Error ? e.message : e)),
    dork
      ? import("./chatCards").then(({ sessionCard }) => sessionCard(env, dork, [{ type: "error", message: text, error: { code: "not_configured", message: text } }], `boat-revoked|${at}`))
      : undefined,
  ]);
}

/** Boat's own words in a worker's or a run's error: what failed because the team's Boat was gone. */
const BOAT_FAILURE = [
  "%Boat ended Dorks' sign-in%",
  "%not connected Boat%",
  "%Connect Boat first%",
  "%Boat refused Dorks' sign-in%",
  "%Boat's sign-in could not be renewed%",
  "%Boat's sign-in is being renewed%",
];
const like = (column: string) => `(${BOAT_FAILURE.map(() => `${column} like ?`).join(" or ")})`;

/**
 * After Boat is connected again: workers that failed to start or wake for want of it are woken (their queued messages follow once they
 * are up), and build runs that failed on it in the last day run again, the newest per build. Answers what it retried.
 */
export async function retryAfterBoatReconnect(env: RuntimeEnv, orgId: string) {
  const since = Date.now() - 24 * 3600_000;
  const { results: sessions } = await env.DB.prepare(
    `select id from runtime_sessions where org_id = ? and deleting = 0 and archived = 0 and (state = 'error' or (state = 'sleeping' and bridge_connected_at is null)) and ${like("last_error")}`,
  )
    .bind(orgId, ...BOAT_FAILURE)
    .all<{ id: string }>();
  const { dispatch } = await import("./lifecycle");
  let woken = 0;
  for (const s of sessions) {
    try {
      if (await dispatch(env, s.id, { t: "wake" })) woken++;
    } catch (e) {
      console.error(`boat reconnect: ${s.id.slice(0, 8)} not woken`, e instanceof Error ? e.message : e);
    }
  }
  const { results: runs } = await env.DB.prepare(
    `select r.build_id, r.kind, r.started_by, r.dork_id from build_runs r where r.org_id = ? and r.status = 'failed' and r.created_at > ? and ${like("r.error")}
       and not exists (select 1 from build_runs n where n.build_id = r.build_id and n.created_at > r.created_at)`,
  )
    .bind(orgId, since, ...BOAT_FAILURE)
    .all<{ build_id: string; kind: "image" | "trial"; started_by: string; dork_id: string | null }>();
  const { startRun } = await import("./buildRuns");
  let rerun = 0;
  for (const r of runs) {
    try {
      await startRun(env, orgId, r.build_id, { kind: r.kind, by: r.started_by, dorkId: r.dork_id, ...(r.started_by.startsWith("dork:") && r.dork_id ? { draftOf: r.dork_id } : {}) });
      rerun++;
    } catch (e) {
      console.error(`boat reconnect: build ${r.build_id.slice(0, 8)} not run again`, e instanceof Error ? e.message : e);
    }
  }
  if (woken || rerun) console.log(`boat oauth ${orgId.slice(0, 8)}: reconnected, ${woken} workers woken, ${rerun} build runs started again`);
  return { woken, rerun };
}
