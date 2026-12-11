// iOS simulators for Linux workers (handlemotion/dorks docs/mac-workers.md, "Simulators on Linux"): a worker leases one hosted simulator at
// a time from Limrun (core limrun.ts) with its simulator_* tools (infra/bridge/src/simulator.ts), which call the bridge's `simulator` op
// here. The team's own Limrun key (bring your own; Dorks' behind HOSTED_SIMULATORS) never leaves this Worker: the box gets only the
// instance's own token and URLs. A lease ends when the worker releases it, goes to sleep or is deleted (jobs.ts), when Limrun's idle or
// hard timeout ends the instance, or at the latest when the minute cron's sweep finds it past its deadline or its worker gone.
import { limrunClient, LimrunError, type IosModel, type LimrunClient } from "@dorks/core/limrun";
import type { RuntimeEnv } from "./env";
import type { SessionRow } from "./lifecycle";
import { capsFor, checkCaps, endUsage, RuntimeCapError, sessionMember, simulatorCredentials, startUsage, type RuntimesEnv } from "./runtimes";

export class SimulatorError extends Error {
  constructor(
    readonly status: 400 | 403 | 409 | 412 | 429 | 502,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** Limrun ends an instance with no activity for this long (its own clock), whatever happens to Dorks. */
export const SIMULATOR_IDLE = "10m";
const NO_KEY = "Simulators run on your Limrun account: connect it in Settings › Connections (Limrun's Entry plan is $20 a month).";

type Lease = { instanceId: string; model: IosModel; apiUrl: string; token: string; mcpUrl: string; streamUrl: string | null; expiresAt: number };

async function clientFor(env: RuntimesEnv, orgId: string): Promise<{ lim: LimrunClient; billing: "byo" | "dorks-hosted" } | null> {
  const creds = await simulatorCredentials(env, orgId);
  return creds ? { lim: limrunClient({ apiKey: creds.apiKey, baseUrl: creds.baseUrl }), billing: creds.billing } : null;
}

const openLease = (env: RuntimeEnv, sessionId: string) =>
  env.DB.prepare("select resource_id, expires_at from runtime_usage where session_id = ? and kind = 'simulator' and ended_at is null order by started_at desc limit 1")
    .bind(sessionId)
    .first<{ resource_id: string; expires_at: number }>();

const asError = (e: unknown) => {
  if (e instanceof LimrunError)
    return new SimulatorError(e.status === 401 || e.status === 403 ? 412 : 502, "failed", e.status === 401 ? "Limrun refused the team's key: connect it again in Settings › Connections." : e.message);
  return e;
};

/** The `simulator` op: {action: status | lease | release | upload, model?, name?}. */
export async function simulatorOp(env: RuntimesEnv, s: SessionRow, args: Record<string, unknown>) {
  const row = await env.DB.prepare("select location, state, archived from runtime_sessions where id = ?").bind(s.id).first<{ location: string | null; state: string; archived: number }>();
  if (row?.location === "mac") throw new SimulatorError(409, "not_available", "A Mac worker has Xcode's own simulators: use xcrun simctl instead.");
  if (row?.location === "local") throw new SimulatorError(409, "not_available", "A local worker has no hosted simulators.");
  const action = args.action;
  const client = await clientFor(env, s.org_id);
  try {
    if (action === "status") {
      const open = await openLease(env, s.id);
      return { connected: !!client, billing: client?.billing ?? null, lease: open && client ? await leaseOf(client.lim, open.resource_id, open.expires_at) : null };
    }
    if (!client) throw new SimulatorError(412, "onboarding_incomplete", NO_KEY);
    if (action === "lease") {
      if (!row || row.archived || (row.state !== "working" && row.state !== "idle")) throw new SimulatorError(409, "sleeping", "This worker is asleep");
      const open = await openLease(env, s.id);
      if (open) {
        const lease = await leaseOf(client.lim, open.resource_id, open.expires_at);
        if (lease) return { lease, reused: true };
        await endUsage(env, open.resource_id); // Limrun ended it on its own (idle or hard timeout)
      }
      const member = await sessionMember(env, s.id);
      await checkCaps(env, "simulator", member?.userId ?? null, s.id).catch((e) => Promise.reject(e instanceof RuntimeCapError ? new SimulatorError(429, e.code, e.message) : e));
      const caps = capsFor(env, "simulator");
      const model: IosModel = args.model === "ipad" ? "ipad" : "iphone";
      const inst = await client.lim.createIos({
        labels: { "dorks-org": s.org_id, "dorks-session": s.id },
        model,
        inactivityTimeout: SIMULATOR_IDLE,
        hardTimeout: `${caps.maxMinutes}m`,
      });
      const expiresAt = Date.now() + caps.maxMinutes * 60_000;
      await startUsage(env, { orgId: s.org_id, userId: member?.userId ?? null, sessionId: s.id, kind: "simulator", billing: client.billing, resourceId: inst.metadata.id, expiresAt });
      const lease = toLease(inst, expiresAt, model);
      if (!lease) {
        await release(env, client.lim, inst.metadata.id);
        throw new SimulatorError(502, "failed", inst.status?.errorMessage ? `Limrun could not start the simulator: ${inst.status.errorMessage}` : "Limrun's simulator did not come up.");
      }
      return { lease, reused: false };
    }
    if (action === "release") {
      const open = await openLease(env, s.id);
      if (open) await release(env, client.lim, open.resource_id);
      return { released: !!open };
    }
    if (action === "upload") {
      if (!(await openLease(env, s.id))) throw new SimulatorError(409, "no_lease", "Lease a simulator first (simulator_lease).");
      const base = typeof args.name === "string" ? args.name.replace(/[^A-Za-z0-9._-]/g, "_").slice(-80) : "app.zip";
      const asset = await client.lim.createAppAsset(`dorks-${s.id.slice(0, 8)}-${Date.now()}-${base}`);
      if (!asset.signedUploadUrl || !asset.signedDownloadUrl) throw new SimulatorError(502, "failed", "Limrun gave no upload URL");
      return { uploadUrl: asset.signedUploadUrl, downloadUrl: asset.signedDownloadUrl };
    }
  } catch (e) {
    throw asError(e);
  }
  throw new SimulatorError(400, "invalid", "action must be status, lease, release or upload");
}

function toLease(inst: Awaited<ReturnType<LimrunClient["getIos"]>>, expiresAt: number, model: IosModel): Lease | null {
  const st = inst.status;
  if (st?.state !== "ready" || !st.apiUrl || !st.token || !st.mcpUrl) return null;
  return { instanceId: inst.metadata.id, model, apiUrl: st.apiUrl, token: st.token, mcpUrl: st.mcpUrl, streamUrl: st.signedStreamUrl ?? null, expiresAt };
}

async function leaseOf(lim: LimrunClient, id: string, expiresAt: number): Promise<Lease | null> {
  const inst = await lim.getIos(id).catch((e) => (e instanceof LimrunError && e.status === 404 ? null : Promise.reject(e)));
  return inst ? toLease(inst, expiresAt, "iphone") : null;
}

async function release(env: RuntimeEnv, lim: LimrunClient, instanceId: string) {
  await lim.deleteIos(instanceId);
  await endUsage(env, instanceId);
}

/** A worker that sleeps or is deleted lets its simulator go (jobs.ts pause and destroy). Never throws: the sweep retries. */
export async function releaseSessionSimulators(env: RuntimesEnv, orgId: string, sessionId: string) {
  const { results } = await env.DB.prepare("select resource_id from runtime_usage where session_id = ? and kind = 'simulator' and ended_at is null").bind(sessionId).all<{ resource_id: string }>();
  if (!results.length) return;
  const client = await clientFor(env, orgId).catch(() => null);
  for (const r of results) {
    try {
      if (client) await client.lim.deleteIos(r.resource_id);
      await endUsage(env, r.resource_id);
    } catch (e) {
      console.error(`simulator ${sessionId.slice(0, 8)}: release failed, the sweep retries`, e instanceof Error ? e.message.slice(0, 200) : e);
    }
  }
}

/**
 * The minute cron (index.ts): paid minutes nothing else ends. A row past its provider's own end (Namespace's deadline, Limrun's hard
 * timeout) is closed there; a simulator whose worker sleeps or is gone is released; a Mac whose worker sleeps or is gone (its destroy
 * failed) is destroyed again.
 */
export async function sweepRuntimes(env: RuntimesEnv, now = Date.now()) {
  await env.DB.prepare("update runtime_usage set ended_at = expires_at where ended_at is null and expires_at <= ?").bind(now).run();
  const { results } = await env.DB.prepare(
    `select u.org_id, u.session_id, u.kind, u.resource_id from runtime_usage u left join runtime_sessions s on s.id = u.session_id
     where u.ended_at is null and u.started_at < ? and (s.id is null or s.deleting = 1 or s.state in ('sleeping', 'error') or (u.kind = 'mac' and s.box_id is not u.resource_id)) limit 50`,
  )
    .bind(now - 2 * 60_000)
    .all<{ org_id: string; session_id: string; kind: string; resource_id: string }>();
  let ended = 0;
  for (const r of results) {
    try {
      if (r.kind === "simulator") await releaseSessionSimulators(env, r.org_id, r.session_id);
      else {
        const { macBoxFor } = await import("./macRuntime");
        await (await macBoxFor(env, r.org_id)).delete(r.resource_id);
      }
      ended++;
    } catch (e) {
      console.error(`runtimes: sweep ${r.kind} ${r.resource_id.slice(0, 12)}`, e instanceof Error ? e.message.slice(0, 200) : e);
    }
  }
  return ended;
}
