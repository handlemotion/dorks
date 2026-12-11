// Mac workers and simulator leases as a member's paid minutes (handlemotion/dorks docs/mac-workers.md): who pays (the workspace's own
// Namespace or Run Cloud account, or later Dorks' own behind a flag), each member's caps, the usage rows, and the view the app shows.
import { billedMinutes, DEFAULT_RUNTIME_CAPS, RUNTIME_KINDS, RUNTIME_USD_PER_MINUTE, type RuntimeBilling, type RuntimeCaps, type RuntimeKind, type RuntimeUsageView } from "@dorks/shared";
import type { RuntimeEnv } from "./env";
import { getSecret } from "./secrets";

/** Org secrets the runtime reads (never an agent's environment): the workspace's own Namespace token and region, and Run Cloud key. */
export const NAMESPACE_TOKEN = "NAMESPACE_TOKEN";
export const NAMESPACE_REGION = "NAMESPACE_REGION";
export const RUNCLOUD_API_KEY = "RUNCLOUD_API_KEY";

export type RuntimesEnv = RuntimeEnv & {
  /** Dorks-hosted Mac minutes (a future plan): "1" or "*" for every org, else a comma list of org ids. Unset: off, BYO only. */
  HOSTED_MAC?: string;
  /** Secret: Dorks' own Namespace token, used only for dorks-hosted Macs. */
  NAMESPACE_HOSTED_TOKEN?: string;
  NAMESPACE_HOSTED_REGION?: string;
  /** Dorks-hosted simulators, as HOSTED_MAC. */
  HOSTED_SIMULATORS?: string;
  /** Secret: Dorks' own Run Cloud key, used only for dorks-hosted simulators. */
  RUNCLOUD_HOSTED_API_KEY?: string;
  /** DEV=1 only: a fake Run Cloud API (scripts and the local mock). */
  DEV_RUNCLOUD_URL?: string;
  /** Caps per member, overriding DEFAULT_RUNTIME_CAPS: MAC_CAPS / SIMULATOR_CAPS as "concurrent,monthlyMinutes,maxMinutes". */
  MAC_CAPS?: string;
  SIMULATOR_CAPS?: string;
};

const flagOn = (v: string | undefined, orgId: string) =>
  !!v &&
  (v === "1" ||
    v === "*" ||
    v
      .split(",")
      .map((s) => s.trim())
      .includes(orgId));

export type MacCredentials = { billing: RuntimeBilling; token: string; region?: string };
export type SimulatorCredentials = { billing: RuntimeBilling; apiKey: string; baseUrl?: string };

/** The account a Mac worker runs on: the workspace's own Namespace token, else Dorks' (only with HOSTED_MAC on for the org). */
export async function macCredentials(env: RuntimesEnv, orgId: string): Promise<MacCredentials | null> {
  const token = await getSecret(env, orgId, NAMESPACE_TOKEN);
  if (token) return { billing: "byo", token, region: (await getSecret(env, orgId, NAMESPACE_REGION)) || undefined };
  if (flagOn(env.HOSTED_MAC, orgId) && env.NAMESPACE_HOSTED_TOKEN) return { billing: "dorks-hosted", token: env.NAMESPACE_HOSTED_TOKEN, region: env.NAMESPACE_HOSTED_REGION || undefined };
  return null;
}

/** The account a simulator is leased on: the workspace's own Run Cloud key, else Dorks' (only with HOSTED_SIMULATORS on). */
export async function simulatorCredentials(env: RuntimesEnv, orgId: string): Promise<SimulatorCredentials | null> {
  const baseUrl = env.DEV === "1" && env.DEV_RUNCLOUD_URL ? env.DEV_RUNCLOUD_URL : undefined;
  const apiKey = await getSecret(env, orgId, RUNCLOUD_API_KEY);
  if (apiKey) return { billing: "byo", apiKey, baseUrl };
  if (flagOn(env.HOSTED_SIMULATORS, orgId) && env.RUNCLOUD_HOSTED_API_KEY) return { billing: "dorks-hosted", apiKey: env.RUNCLOUD_HOSTED_API_KEY, baseUrl };
  return null;
}

/** What hosted runtimes this org may use (Settings shows them, new sessions offer them). */
export const hostedOn = (env: RuntimesEnv, orgId: string) => ({
  mac: flagOn(env.HOSTED_MAC, orgId) && !!env.NAMESPACE_HOSTED_TOKEN,
  simulator: flagOn(env.HOSTED_SIMULATORS, orgId) && !!env.RUNCLOUD_HOSTED_API_KEY,
});

/** A member's caps for a runtime: the defaults, or the Worker's MAC_CAPS / SIMULATOR_CAPS. */
export function capsFor(env: RuntimesEnv, kind: RuntimeKind): RuntimeCaps {
  const raw = kind === "mac" ? env.MAC_CAPS : env.SIMULATOR_CAPS;
  const def = DEFAULT_RUNTIME_CAPS[kind];
  const [c, m, x] = (raw ?? "").split(",").map((s) => (s.trim() ? Number(s.trim()) : undefined));
  const ok = (n: number | undefined, d: number) => (n !== undefined && Number.isFinite(n) && n >= 0 ? n : d);
  return { concurrent: ok(c, def.concurrent), monthlyMinutes: ok(m, def.monthlyMinutes), maxMinutes: Math.max(1, ok(x, def.maxMinutes)) };
}

export const monthStart = (now: number) => {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
};

type UsageRow = { id: string; session_id: string; kind: RuntimeKind; billing: RuntimeBilling; usd_per_minute: number; started_at: number; ended_at: number | null; expires_at: number };

/** A row's minutes: up to its end, else up to now (but never past when the provider ended it). */
const rowMinutes = (r: Pick<UsageRow, "started_at" | "ended_at" | "expires_at">, now: number) => billedMinutes(Math.min(r.ended_at ?? now, r.expires_at) - r.started_at);

export class RuntimeCapError extends Error {
  readonly status = 429;
  readonly code = "limit_reached";
}

/**
 * Refuses a new Mac or lease past the member's caps: `concurrent` running now (this session's own excepted: a replacement of its
 * Mac is not a second one), or `monthlyMinutes` used this month. No member (an automation's worker): no member caps.
 */
export async function checkCaps(env: RuntimesEnv, kind: RuntimeKind, userId: string | null, sessionId: string, now = Date.now()) {
  if (!userId) return;
  const caps = capsFor(env, kind);
  const { results } = await env.DB.prepare("select session_id, started_at, ended_at, expires_at from runtime_usage where user_id = ? and kind = ? and (ended_at is null or started_at >= ?)")
    .bind(userId, kind, monthStart(now))
    .all<Pick<UsageRow, "session_id" | "started_at" | "ended_at" | "expires_at">>();
  const label = kind === "mac" ? "Mac workers" : "simulators";
  const running = results.filter((r) => r.ended_at === null && r.expires_at > now && r.session_id !== sessionId).length;
  if (caps.concurrent > 0 && running >= caps.concurrent)
    throw new RuntimeCapError(`You have ${running} ${label} running, the most at once (${caps.concurrent}). Let one go to sleep or release it, then try again.`);
  const used = results.filter((r) => r.started_at >= monthStart(now)).reduce((n, r) => n + rowMinutes(r, now), 0);
  if (caps.monthlyMinutes > 0 && used >= caps.monthlyMinutes) throw new RuntimeCapError(`You have used your ${caps.monthlyMinutes} minutes of ${label} this month. They reset on the 1st.`);
}

/** The member a session's paid minutes count for: the one it runs for, else its starter. */
export async function sessionMember(env: RuntimeEnv, sessionId: string): Promise<{ orgId: string; userId: string | null; title: string | null } | null> {
  const r = await env.DB.prepare("select org_id, coalesce(account_user_id, created_by) as user_id, title from runtime_sessions where id = ?")
    .bind(sessionId)
    .first<{ org_id: string; user_id: string | null; title: string | null }>();
  return r ? { orgId: r.org_id, userId: r.user_id, title: r.title } : null;
}

/** Opens a usage row (idempotent on the resource: a retried job adopts its row). */
export async function startUsage(
  env: RuntimeEnv,
  u: { orgId: string; userId: string | null; sessionId: string; kind: RuntimeKind; billing: RuntimeBilling; resourceId: string; expiresAt: number },
  now = Date.now(),
) {
  const open = await env.DB.prepare("select id from runtime_usage where resource_id = ? and ended_at is null").bind(u.resourceId).first<{ id: string }>();
  if (open) return open.id;
  const id = crypto.randomUUID();
  await env.DB.prepare("insert into runtime_usage (id, org_id, user_id, session_id, kind, billing, resource_id, usd_per_minute, started_at, expires_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(id, u.orgId, u.userId, u.sessionId, u.kind, u.billing, u.resourceId, RUNTIME_USD_PER_MINUTE[u.kind], now, u.expiresAt)
    .run();
  return id;
}

/** Closes the open rows of a resource (its VM destroyed, its lease released). Never later than the provider's own end. */
export async function endUsage(env: RuntimeEnv, resourceId: string, now = Date.now()) {
  await env.DB.prepare("update runtime_usage set ended_at = min(?, expires_at) where resource_id = ? and ended_at is null").bind(now, resourceId).run();
}

/** The reader's minutes this month (across workspaces: the caps are theirs), and what runs now. */
export async function usageView(env: RuntimesEnv, orgId: string, userId: string, now = Date.now()): Promise<RuntimeUsageView> {
  const since = monthStart(now);
  const { results } = await env.DB.prepare(
    "select u.id, u.session_id, u.kind, u.billing, u.usd_per_minute, u.started_at, u.ended_at, u.expires_at, s.title from runtime_usage u left join runtime_sessions s on s.id = u.session_id where u.user_id = ? and (u.started_at >= ? or u.ended_at is null)",
  )
    .bind(userId, since)
    .all<UsageRow & { title: string | null }>();
  const [mac, sim] = await Promise.all([macCredentials(env, orgId).catch(() => null), simulatorCredentials(env, orgId).catch(() => null)]);
  const billing: Record<RuntimeKind, RuntimeBilling | null> = { mac: mac?.billing ?? null, simulator: sim?.billing ?? null };
  const cents = (n: number) => Math.round(n * 100) / 100;
  return {
    since,
    kinds: RUNTIME_KINDS.map((kind) => {
      const rows = results.filter((r) => r.kind === kind);
      const month = rows.filter((r) => r.started_at >= since);
      const minutes = month.reduce((n, r) => n + rowMinutes(r, now), 0);
      return {
        kind,
        billing: billing[kind],
        minutes,
        usd: cents(month.reduce((n, r) => n + rowMinutes(r, now) * r.usd_per_minute, 0)),
        caps: capsFor(env, kind),
        active: rows
          .filter((r) => r.ended_at === null && r.expires_at > now)
          .map((r) => ({ sessionId: r.session_id, title: r.title, startedAt: r.started_at, minutes: rowMinutes(r, now), usd: cents(rowMinutes(r, now) * r.usd_per_minute) })),
      };
    }),
  };
}
