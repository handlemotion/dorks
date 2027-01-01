// Durable Worker-side waits (docs/autonomy.md, "Waiting without staying awake"): lets a worker sleep for free instead of keeping its
// sandbox awake with `sleep` or polling loops, and wakes it reliably across sandbox sleep and server restarts.
// Covers:
//   - `timer`: wake after a delay or at a timestamp (30s to 24h)
//   - `simulator_build`: wake when a Run Cloud Xcode build (xcb_...) finishes
//   - `dork`: wake when a peer worker in the same org finishes its current turn
//   - `github_run`: delegates to runWaits.ts (`runtime_run_waits`) for backwards compatibility
import { NOTIFY_TAG, type DorkWait, type DorkWaitKind } from "@dorks/shared";
import type { RuntimeEnv } from "./env";
import { dispatch, publishChange, type SessionRow } from "./lifecycle";
import { runWaitId, runWaitOp, runWaitsBySession, sessionRunWaits } from "./runWaits";
import { readXcodeBuild } from "./simulators";

export const WAIT_TIMER_PREFIX = "wait:";

const MIN_TIMER_MS = 30_000;
const MAX_TIMER_MS = 24 * 60 * 60_000;
const BUILD_GIVE_UP_MS = 2 * 60 * 60_000;
const DORK_GIVE_UP_MS = 6 * 60 * 60_000;
const MAX_WAITS = 10;
const TICK_LIMIT = 50;
const SETTLED = new Set(["idle", "sleeping", "error"]);

export class WaitError extends Error {
  constructor(
    readonly status: 400 | 404 | 409 | 412 | 429,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

type WaitRow = {
  id: string;
  session_id: string;
  org_id: string;
  kind: Exclude<DorkWaitKind, "github_run">;
  target: string;
  label: string;
  note: string | null;
  due_at: number;
  created_at: number;
  checked_at: number;
};

/** One line, and no way out of the <dorks-event> envelope. */
const plain = (s: string, max = 200) =>
  s
    .replace(/[<>\r\n]/g, " ")
    .trim()
    .slice(0, max);

const waitView = (r: Pick<WaitRow, "id" | "kind" | "label" | "note" | "due_at" | "created_at">): DorkWait => ({
  id: r.id,
  kind: r.kind,
  label: r.label,
  ...(r.note ? { note: r.note } : {}),
  ...(r.kind === "timer" ? { dueAt: r.due_at } : {}),
  createdAt: r.created_at,
});

const claim = async (env: RuntimeEnv, id: string) => (await env.DB.prepare("delete from runtime_waits where id = ?").bind(id).run()).meta.changes === 1;

/** Wakes the waiting worker once: only the caller whose delete removed the row wakes it. Re-inserts on dispatch failure. */
async function wake(env: RuntimeEnv, w: WaitRow, source: string, summary: string, extraLines: string[] = []): Promise<boolean> {
  if (!(await claim(env, w.id))) return false;
  if (w.kind === "timer") {
    await env.DB.prepare("delete from runtime_timers where session_id = ? and name = ?")
      .bind(w.session_id, WAIT_TIMER_PREFIX + w.id)
      .run();
  }
  const text = [
    `<${NOTIFY_TAG} source="${source}" kinds="" prs="">`,
    summary,
    "",
    ...extraLines,
    "- This is the durable wait you registered with `wait_for`. Carry on with your task.",
    ...(w.note ? [`- What you said you would do next: ${w.note}`] : []),
    `</${NOTIFY_TAG}>`,
  ].join("\n");
  const cid = "wait-" + crypto.randomUUID();
  try {
    const r = await dispatch(env, w.session_id, { t: "notify" }, { queued: true, command: { cid, body: JSON.stringify({ t: "notify", id: cid, text, kinds: [], prs: [] }), by: source } });
    if (r && !r.rejected) {
      await publishChange(env, w.org_id, w.session_id);
      return true;
    }
    return false;
  } catch (e) {
    console.error("waits: could not wake the worker", e instanceof Error ? e.message.slice(0, 200) : e);
    await env.DB.prepare("insert or ignore into runtime_waits (id, session_id, org_id, kind, target, label, note, due_at, created_at, checked_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(w.id, w.session_id, w.org_id, w.kind, w.target, w.label, w.note, w.due_at, w.created_at, Date.now())
      .run();
    return false;
  }
}

async function activeCount(env: RuntimeEnv, sessionId: string, excludeKind?: string, excludeTarget?: string): Promise<number> {
  const [a, b] = await Promise.all([
    excludeKind && excludeTarget
      ? env.DB.prepare("select count(*) as n from runtime_waits where session_id = ? and not (kind = ? and target = ?)").bind(sessionId, excludeKind, excludeTarget).first<{ n: number }>()
      : env.DB.prepare("select count(*) as n from runtime_waits where session_id = ?").bind(sessionId).first<{ n: number }>(),
    env.DB.prepare("select count(*) as n from runtime_run_waits where session_id = ?").bind(sessionId).first<{ n: number }>(),
  ]);
  return (a?.n ?? 0) + (b?.n ?? 0);
}

function parseTimerDue(a: Record<string, unknown>, now: number): number {
  let dueAt: number | null = null;
  if (typeof a.seconds === "number" && Number.isFinite(a.seconds)) {
    dueAt = now + Math.round(a.seconds * 1000);
  } else if (typeof a.until === "number" && Number.isFinite(a.until)) {
    dueAt = Math.round(a.until);
  } else if (typeof a.until === "string" && a.until.trim()) {
    const parsed = Date.parse(a.until.trim());
    if (Number.isFinite(parsed)) dueAt = parsed;
  }
  if (dueAt === null) throw new WaitError(400, "invalid", "Provide `seconds` (30 to 86400) or an ISO timestamp in `until`.");
  const delta = dueAt - now;
  if (delta < MIN_TIMER_MS) throw new WaitError(400, "invalid", "Wait duration must be at least 30 seconds.");
  if (delta > MAX_TIMER_MS) throw new WaitError(400, "invalid", "Wait duration can be at most 24 hours.");
  return dueAt;
}

function buildTerminal(build: { status: string; artifact?: { installable?: boolean; assetId?: string | null } }): boolean {
  return build.status === "succeeded" || build.status === "failed" || build.status === "cancelled" || (!!build.artifact?.installable && !!build.artifact?.assetId);
}

function formatBuildSummary(
  buildId: string,
  build: { status: string; zone?: string; artifact?: { assetId?: string | null }; failure?: { reason?: string } | null },
  logTail: string | null,
): { summary: string; extra: string[] } {
  const extra: string[] = [];
  if (build.artifact?.assetId) extra.push(`- assetId: ${plain(build.artifact.assetId, 120)}${build.zone ? `, zone: ${plain(build.zone, 80)}` : ""}`);
  if (build.failure?.reason) extra.push(`- failure: ${plain(build.failure.reason, 400)}`);
  if (logTail) extra.push(`- log tail: ${plain(logTail.slice(-600), 600)}`);
  return { summary: `Run Cloud build ${buildId} ended: ${plain(build.status, 40)}.`, extra };
}

async function cancelWaits(env: RuntimeEnv, s: SessionRow, a: Record<string, unknown>): Promise<{ cancelled: number }> {
  let cancelled = 0;
  if (a.all === true) {
    const [r1, r2] = await env.DB.batch([
      env.DB.prepare("delete from runtime_waits where session_id = ?").bind(s.id),
      env.DB.prepare("delete from runtime_run_waits where session_id = ?").bind(s.id),
      env.DB.prepare("delete from runtime_timers where session_id = ? and name like ?").bind(s.id, WAIT_TIMER_PREFIX + "%"),
    ]);
    cancelled = (r1?.meta.changes ?? 0) + (r2?.meta.changes ?? 0);
  } else if (typeof a.id === "string" && a.id.trim()) {
    const id = a.id.trim();
    const gh = /^github_run:([\w.-]+\/[\w.-]+):(\d+)$/.exec(id);
    if (gh) {
      const r = await env.DB.prepare("delete from runtime_run_waits where session_id = ? and repo = ? and run_id = ?").bind(s.id, gh[1]!.toLowerCase(), Number(gh[2])).run();
      cancelled = r.meta.changes ?? 0;
    } else {
      const [r] = await env.DB.batch([
        env.DB.prepare("delete from runtime_waits where session_id = ? and id = ?").bind(s.id, id),
        env.DB.prepare("delete from runtime_timers where session_id = ? and name = ?").bind(s.id, WAIT_TIMER_PREFIX + id),
      ]);
      cancelled = r?.meta.changes ?? 0;
    }
  } else {
    throw new WaitError(400, "invalid", "Provide `id` to cancel one wait, or `all: true` to cancel all.");
  }
  if (cancelled > 0) await publishChange(env, s.org_id, s.id);
  return { cancelled };
}

async function createGithubRunWait(env: RuntimeEnv, s: SessionRow, a: Record<string, unknown>, note: string | null, now: number) {
  let repo = typeof a.repo === "string" ? a.repo : "";
  let runId = typeof a.runId === "number" ? a.runId : NaN;
  if (typeof a.run === "string") {
    const m = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/actions\/runs\/(\d+)/.exec(a.run.trim());
    if (!m) throw new WaitError(400, "invalid", "Name the run by its URL: https://github.com/owner/name/actions/runs/123.");
    repo = m[1]!;
    runId = Number(m[2]);
  }
  const r = await runWaitOp(env, s, { repo, runId, ...(note ? { note } : {}) }, now);
  return { ...r, kind: "github_run", id: runWaitId(repo.toLowerCase(), runId), label: `GitHub Actions run #${runId} (${repo.toLowerCase()})` };
}

async function createTimerWait(env: RuntimeEnv, s: SessionRow, a: Record<string, unknown>, customLabel: string | null, note: string | null, now: number) {
  const dueAt = parseTimerDue(a, now);
  if ((await activeCount(env, s.id)) >= MAX_WAITS) throw new WaitError(429, "limit", `You already have ${MAX_WAITS} active waits.`);
  const id = "w_" + crypto.randomUUID().replaceAll("-", "").slice(0, 16);
  const label = customLabel ?? (note ? note.slice(0, 80) : "wake timer");
  await env.DB.prepare("insert into runtime_waits (id, session_id, org_id, kind, target, label, note, due_at, created_at, checked_at) values (?, ?, ?, 'timer', ?, ?, ?, ?, ?, ?)")
    .bind(id, s.id, s.org_id, id, label, note, dueAt, now, now)
    .run();
  // Sub-minute timers get a delayed Queue message so they fire on time rather than waiting up to 60 s for the minute cron.
  if (dueAt - now <= 60_000) {
    const timerName = WAIT_TIMER_PREFIX + id;
    await env.DB.prepare("insert into runtime_timers (session_id, name, due_at) values (?, ?, ?) on conflict do update set due_at = excluded.due_at").bind(s.id, timerName, dueAt).run();
    try {
      await env.RUNTIME_JOBS?.send({ timer: { sessionId: s.id, name: timerName, dueAt } }, { delaySeconds: Math.max(1, Math.ceil((dueAt - now) / 1000)) });
    } catch (e) {
      console.error("waits: queue timer send failed; the minute cron fires it", e instanceof Error ? e.message : e);
    }
  }
  await publishChange(env, s.org_id, s.id);
  return { waiting: true, id, kind: "timer", label, dueAt };
}

async function createSimulatorBuildWait(env: RuntimeEnv, s: SessionRow, a: Record<string, unknown>, customLabel: string | null, note: string | null, now: number) {
  const buildId = typeof a.buildId === "string" ? a.buildId.trim() : "";
  if (!/^xcb_[A-Za-z0-9]+$/.test(buildId)) throw new WaitError(400, "invalid", "buildId must be a Run Cloud build ID (xcb_...).");
  if ((await activeCount(env, s.id, "simulator_build", buildId)) >= MAX_WAITS) throw new WaitError(429, "limit", `You already have ${MAX_WAITS} active waits.`);
  const check = await readXcodeBuild(env, s.org_id, buildId);
  if (check === "unconfigured") throw new WaitError(412, "onboarding_incomplete", "Run Cloud is not connected for this workspace.");
  if (check === "missing") throw new WaitError(404, "not_found", `Run Cloud has no build ${buildId}.`);
  if (check && buildTerminal(check.build)) {
    return {
      waiting: false,
      kind: "simulator_build",
      status: check.build.status,
      assetId: check.build.artifact?.assetId ?? null,
      zone: check.build.zone ?? null,
      failure: check.build.failure?.reason ?? null,
      logTail: check.logTail,
    };
  }
  const id = "w_" + crypto.randomUUID().replaceAll("-", "").slice(0, 16);
  const label = customLabel ?? `iOS build ${buildId}`;
  const dueAt = now + BUILD_GIVE_UP_MS;
  await env.DB.prepare(
    "insert into runtime_waits (id, session_id, org_id, kind, target, label, note, due_at, created_at, checked_at) values (?, ?, ?, 'simulator_build', ?, ?, ?, ?, ?, ?)" +
      " on conflict (session_id, kind, target) do update set label = excluded.label, note = excluded.note, due_at = excluded.due_at, checked_at = excluded.checked_at",
  )
    .bind(id, s.id, s.org_id, buildId, label, note, dueAt, now, now)
    .run();
  const saved = await env.DB.prepare("select id from runtime_waits where session_id = ? and kind = 'simulator_build' and target = ?").bind(s.id, buildId).first<{ id: string }>();
  await publishChange(env, s.org_id, s.id);
  return { waiting: true, id: saved?.id ?? id, kind: "simulator_build", label };
}

async function createDorkWait(env: RuntimeEnv, s: SessionRow, a: Record<string, unknown>, customLabel: string | null, note: string | null, now: number) {
  const dorkId = typeof a.dorkId === "string" ? a.dorkId.trim() : "";
  if (!dorkId) throw new WaitError(400, "invalid", "dorkId is required.");
  if (dorkId === s.id) throw new WaitError(400, "invalid", "A worker cannot wait on itself.");
  if ((await activeCount(env, s.id, "dork", dorkId)) >= MAX_WAITS) throw new WaitError(429, "limit", `You already have ${MAX_WAITS} active waits.`);
  const target = await env.DB.prepare("select id, title, state, queued, preview, last_error from runtime_sessions where id = ? and org_id = ? and deleting = 0")
    .bind(dorkId, s.org_id)
    .first<{ id: string; title: string; state: string; queued: number; preview: string | null; last_error: string | null }>();
  if (!target) throw new WaitError(404, "not_found", "No such worker in this workspace.");
  const pendingMsg = await env.DB.prepare("select 1 as x from runtime_queued_messages where session_id = ? limit 1").bind(dorkId).first<{ x: number }>();
  if (SETTLED.has(target.state) && !target.queued && !pendingMsg) {
    return { waiting: false, kind: "dork", state: target.state, title: target.title, preview: target.preview ?? null, error: target.last_error ?? null };
  }
  const id = "w_" + crypto.randomUUID().replaceAll("-", "").slice(0, 16);
  const label = customLabel ?? `worker "${plain(target.title, 60)}"`;
  const dueAt = now + DORK_GIVE_UP_MS;
  await env.DB.prepare(
    "insert into runtime_waits (id, session_id, org_id, kind, target, label, note, due_at, created_at, checked_at) values (?, ?, ?, 'dork', ?, ?, ?, ?, ?, ?)" +
      " on conflict (session_id, kind, target) do update set label = excluded.label, note = excluded.note, due_at = excluded.due_at, checked_at = excluded.checked_at",
  )
    .bind(id, s.id, s.org_id, dorkId, label, note, dueAt, now, now)
    .run();
  const saved = await env.DB.prepare("select id from runtime_waits where session_id = ? and kind = 'dork' and target = ?").bind(s.id, dorkId).first<{ id: string }>();
  await publishChange(env, s.org_id, s.id);
  return { waiting: true, id: saved?.id ?? id, kind: "dork", label };
}

/** The bridge's `wait` op: create, list, or cancel durable waits. */
export async function waitOp(env: RuntimeEnv, s: SessionRow, a: Record<string, unknown>, now = Date.now()): Promise<Record<string, unknown>> {
  const action = typeof a.action === "string" ? a.action : "create";
  if (action === "list") return { waits: await sessionWaits(env, s.id) };
  if (action === "cancel") return cancelWaits(env, s, a);
  if (action !== "create") throw new WaitError(400, "invalid", "action must be create, list or cancel.");
  if (s.archived || s.deleting) throw new WaitError(409, "archived", "This worker is archived or being deleted.");

  const rawNote = typeof a.note === "string" ? a.note : typeof a.next === "string" ? a.next : "";
  const note = rawNote.trim() ? plain(rawNote.trim(), 200) : null;
  const customLabel = typeof a.label === "string" && a.label.trim() ? plain(a.label.trim(), 120) : null;

  switch (a.kind) {
    case "github_run":
      return createGithubRunWait(env, s, a, note, now);
    case "timer":
      return createTimerWait(env, s, a, customLabel, note, now);
    case "simulator_build":
      return createSimulatorBuildWait(env, s, a, customLabel, note, now);
    case "dork":
      return createDorkWait(env, s, a, customLabel, note, now);
    default:
      throw new WaitError(400, "invalid", "kind must be timer, github_run, simulator_build or dork.");
  }
}

/** Fires one due `timer` wait (called from timers.ts `fireTimer` for sub-minute Queue timers). */
export async function fireWaitTimer(env: RuntimeEnv, id: string): Promise<boolean> {
  const w = await env.DB.prepare("select * from runtime_waits where id = ? and kind = 'timer'").bind(id).first<WaitRow>();
  if (!w) return false;
  return wake(env, w, "wait", `Your wake timer ("${plain(w.label, 120)}") has fired.`);
}

/** Wakes any workers waiting on peer worker `dorkId` once that worker settles (called from lifecycle.ts `dispatch`). */
export async function notifyDorkWaits(env: RuntimeEnv, dorkId: string): Promise<number> {
  const { results } = await env.DB.prepare("select * from runtime_waits where kind = 'dork' and target = ?").bind(dorkId).all<WaitRow>();
  if (!results.length) return 0;
  const target = await env.DB.prepare("select id, title, state, queued, preview, last_error, deleting from runtime_sessions where id = ?")
    .bind(dorkId)
    .first<{ id: string; title: string; state: string; queued: number; preview: string | null; last_error: string | null; deleting: number }>();
  if (target && !target.deleting) {
    const pendingMsg = await env.DB.prepare("select 1 as x from runtime_queued_messages where session_id = ? limit 1").bind(dorkId).first<{ x: number }>();
    if (!SETTLED.has(target.state) || target.queued || pendingMsg) return 0;
  }
  const summary =
    !target || target.deleting ? `Worker ${dorkId} was deleted while you were waiting on it.` : `Worker "${plain(target.title, 80)}" (${dorkId}) finished its turn (state: ${target.state}).`;
  const extra: string[] = [];
  if (target && !target.deleting) {
    if (target.last_error && target.state === "error") extra.push(`- Error: ${plain(target.last_error, 300)}`);
    if (target.preview) extra.push(`- Latest reply preview: ${plain(target.preview, 300)}`);
    extra.push(`- Call \`dork_get\` or \`dork_read\` with "${dorkId}" for its full output.`);
  }
  let woken = 0;
  for (const w of results) if (await wake(env, w, "wait", summary, extra)) woken++;
  return woken;
}

async function tickTimers(env: RuntimeEnv, now: number): Promise<number> {
  const { results } = await env.DB.prepare("select * from runtime_waits where kind = 'timer' and due_at <= ? order by due_at limit ?").bind(now, TICK_LIMIT).all<WaitRow>();
  let woken = 0;
  for (const w of results) {
    if (await wake(env, w, "wait", `Your wake timer ("${plain(w.label, 120)}") has fired.`)) woken++;
  }
  return woken;
}

async function tickBuilds(env: RuntimeEnv, now: number): Promise<number> {
  const { results } = await env.DB.prepare("select * from runtime_waits where kind = 'simulator_build' order by checked_at limit ?").bind(TICK_LIMIT).all<WaitRow>();
  let woken = 0;
  for (const w of results) {
    await env.DB.prepare("update runtime_waits set checked_at = ? where id = ?").bind(now, w.id).run();
    const check = await readXcodeBuild(env, w.org_id, w.target).catch(() => null);
    if (check === "unconfigured" || check === "missing") {
      if (await wake(env, w, "wait", `Run Cloud build ${w.target} can no longer be read (${check}).`)) woken++;
    } else if (check && buildTerminal(check.build)) {
      const { summary, extra } = formatBuildSummary(w.target, check.build, check.logTail);
      if (await wake(env, w, "wait", summary, extra)) woken++;
    } else if (now >= w.due_at) {
      if (await wake(env, w, "wait", `Run Cloud build ${w.target} has not ended after 2 hours.`)) woken++;
    }
  }
  return woken;
}

async function tickDorks(env: RuntimeEnv, now: number): Promise<number> {
  const { results } = await env.DB.prepare("select * from runtime_waits where kind = 'dork' order by checked_at limit ?").bind(TICK_LIMIT).all<WaitRow>();
  let woken = 0;
  for (const w of results) {
    await env.DB.prepare("update runtime_waits set checked_at = ? where id = ?").bind(now, w.id).run();
    const target = await env.DB.prepare("select id, title, state, queued, preview, last_error, deleting from runtime_sessions where id = ?")
      .bind(w.target)
      .first<{ id: string; title: string; state: string; queued: number; preview: string | null; last_error: string | null; deleting: number }>();
    if (!target || target.deleting) {
      if (await wake(env, w, "wait", `Worker ${w.target} was deleted while you were waiting on it.`)) woken++;
      continue;
    }
    const pendingMsg = await env.DB.prepare("select 1 as x from runtime_queued_messages where session_id = ? limit 1").bind(w.target).first<{ x: number }>();
    if (SETTLED.has(target.state) && !target.queued && !pendingMsg) {
      const extra: string[] = [];
      if (target.last_error && target.state === "error") extra.push(`- Error: ${plain(target.last_error, 300)}`);
      if (target.preview) extra.push(`- Latest reply preview: ${plain(target.preview, 300)}`);
      extra.push(`- Call \`dork_get\` or \`dork_read\` with "${w.target}" for its full output.`);
      if (await wake(env, w, "wait", `Worker "${plain(target.title, 80)}" (${w.target}) finished its turn (state: ${target.state}).`, extra)) woken++;
    } else if (now >= w.due_at) {
      if (await wake(env, w, "wait", `Worker "${plain(target.title, 80)}" (${w.target}) is still running after 6 hours.`)) woken++;
    }
  }
  return woken;
}

/** The minute cron: fires due timers, polls pending Run Cloud builds, and catches any peer-worker waits whose transition was missed. */
export async function waitTick(env: RuntimeEnv, now = Date.now()): Promise<number> {
  return (await tickTimers(env, now)) + (await tickBuilds(env, now)) + (await tickDorks(env, now));
}

/** All active durable waits for one session (both `runtime_waits` and `runtime_run_waits`), oldest first. */
export async function sessionWaits(env: RuntimeEnv, sessionId: string): Promise<DorkWait[]> {
  const [{ results }, runs] = await Promise.all([
    env.DB.prepare("select id, kind, label, note, due_at, created_at from runtime_waits where session_id = ? order by created_at")
      .bind(sessionId)
      .all<Pick<WaitRow, "id" | "kind" | "label" | "note" | "due_at" | "created_at">>(),
    sessionRunWaits(env, sessionId),
  ]);
  return [...results.map(waitView), ...runs].sort((a, b) => a.createdAt - b.createdAt);
}

/** Batch-loads active durable waits for a list of sessions (for `GET /dorks`). */
export async function waitsBySession(env: RuntimeEnv, sessionIds: string[]): Promise<Map<string, DorkWait[]>> {
  const out = new Map<string, DorkWait[]>();
  if (!sessionIds.length) return out;
  const marks = sessionIds.map(() => "?").join(", ");
  const [{ results }, runs] = await Promise.all([
    env.DB.prepare(`select id, session_id, kind, label, note, due_at, created_at from runtime_waits where session_id in (${marks}) order by created_at`)
      .bind(...sessionIds)
      .all<Pick<WaitRow, "id" | "session_id" | "kind" | "label" | "note" | "due_at" | "created_at">>(),
    runWaitsBySession(env, sessionIds),
  ]);
  for (const r of results) {
    const list = out.get(r.session_id) ?? [];
    list.push(waitView(r));
    out.set(r.session_id, list);
  }
  for (const [sid, list] of runs) {
    const merged = [...(out.get(sid) ?? []), ...list].sort((a, b) => a.createdAt - b.createdAt);
    out.set(sid, merged);
  }
  return out;
}

export const deleteSessionWaits = (env: RuntimeEnv, sessionId: string) => env.DB.prepare("delete from runtime_waits where session_id = ?").bind(sessionId);
