// iOS simulators for Linux workers (handlemotion/dorks docs/mac-workers.md, "Simulators on Linux"): a worker leases one hosted simulator at
// a time from Run Cloud (core runcloud.ts) with its simulator_* tools (infra/bridge/src/simulator.ts), which call the bridge's `simulator` op
// here. The team's own Run Cloud key (bring your own; Dorks' behind HOSTED_SIMULATORS) never leaves this Worker: Run Cloud scopes no
// credential to one session, so the box asks this op for every tap, screenshot and install, and gets back only results. A lease ends when the
// worker releases it, goes to sleep or is deleted (jobs.ts), when Run Cloud's idle or hard timeout ends the session, or at the latest when the
// minute cron's sweep finds it past its deadline or its worker gone.
import { runcloudClient, RunCloudError, type Interaction, type IosModel, type IosSession, type RunCloudClient, type XcodeBuildSubmit } from "@dorks/core/runcloud";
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

/** Run Cloud ends a session with no activity for this long (its own clock), whatever happens to Dorks. */
export const SIMULATOR_IDLE = "10m";
/** The most actions one `use` call runs. */
const MAX_ACTIONS = 20;
const MAX_SOURCE_BYTES = 500 * 1024 * 1024;
const MAX_BUILD_LOG_CHARS = 6_000;
const NO_KEY = "Simulators run on your Run Cloud account: connect it in Settings › Connections (Run Cloud bills $0.02 an active minute, with $15 a month free once a card is on file).";

const safeName = (v: unknown, max = 200) => (typeof v === "string" && v.trim() && !/[\r\n\0]/.test(v) ? v.trim().slice(0, max) : undefined);

/** Unsigned iOS simulator build request for Run Cloud: forces iphonesimulator and strips signing or arbitrary fields. */
function toXcodeRequest(raw: unknown): Record<string, unknown> {
  const o = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const bad = (m: string) => new SimulatorError(400, "invalid", m);
  const out: Record<string, unknown> = { sdk: "iphonesimulator" };
  out.simulatorArchitecture = o.simulatorArchitecture === "universal" ? "universal" : "arm64";
  if (o.configuration !== undefined) {
    if (o.configuration !== "Debug" && o.configuration !== "Release") throw bad("configuration must be Debug or Release");
    out.configuration = o.configuration;
  }
  if (o.xcodeVersion !== undefined) {
    if (o.xcodeVersion !== "26.5" && o.xcodeVersion !== "27.2") throw bad("xcodeVersion must be 26.5 or 27.2");
    out.xcodeVersion = o.xcodeVersion;
  }
  const appId = safeName(o.applicationId, 200);
  if (appId) {
    if (!/^[A-Za-z0-9_.:-]{1,200}$/.test(appId)) throw bad("applicationId has invalid characters");
    out.applicationId = appId;
  }
  const zone = safeName(o.zone, 80);
  if (zone) out.zone = zone;
  const rnRaw = o.reactNative && typeof o.reactNative === "object" && !Array.isArray(o.reactNative) ? (o.reactNative as Record<string, unknown>) : null;
  if (rnRaw) {
    const expoAppDir = safeName(rnRaw.expoAppDir, 200);
    if (expoAppDir && (expoAppDir.startsWith("/") || expoAppDir.split("/").includes(".."))) throw bad("expoAppDir must be a relative path");
    out.reactNative = expoAppDir ? { expoAppDir } : {};
  }
  const reuseRaw = o.reuse && typeof o.reuse === "object" && !Array.isArray(o.reuse) ? (o.reuse as Record<string, unknown>) : null;
  if (reuseRaw && reuseRaw.basisBuildId !== undefined) {
    const basisBuildId = safeName(reuseRaw.basisBuildId, 80);
    if (!basisBuildId || !/^xcb_[A-Za-z0-9]+$/.test(basisBuildId)) throw bad("reuse.basisBuildId must be a Run Cloud build ID (xcb_...)");
    out.reuse = { basisBuildId };
    out.configuration = "Release";
    if (!out.reactNative) out.reactNative = {};
    return out;
  }
  const workspace = safeName(o.workspace, 200);
  const project = safeName(o.project, 200);
  const scheme = safeName(o.scheme, 200);
  if (workspace && project) throw bad("pass either workspace or project, not both");
  if (workspace) out.workspace = workspace;
  if (project) out.project = project;
  if (scheme) out.scheme = scheme;
  return out;
}

function toSourceUpload(raw: unknown): XcodeBuildSubmit["sourceUpload"] {
  const o = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const byteSize = Number(o.byteSize);
  const sha256 = String(o.sha256 ?? "");
  if (!Number.isSafeInteger(byteSize) || byteSize <= 0 || byteSize > MAX_SOURCE_BYTES) throw new SimulatorError(400, "invalid", "sourceUpload.byteSize must be between 1 byte and 500 MiB");
  if (!/^[0-9a-f]{64}$/i.test(sha256)) throw new SimulatorError(400, "invalid", "sourceUpload.sha256 must be a 64-character hex digest");
  const filename = typeof o.filename === "string" ? o.filename.replace(/[^A-Za-z0-9._-]/g, "_").slice(-80) || "source.tar.gz" : "source.tar.gz";
  return { filename, byteSize, sha256: sha256.toLowerCase() };
}

/** What the box holds: no token, no URL it can drive the simulator with. `streamUrl` is the signed viewer link for the user. */
type Lease = { instanceId: string; model: IosModel; streamUrl: string | null; expiresAt: number };

async function clientFor(env: RuntimesEnv, orgId: string): Promise<{ rc: RunCloudClient; billing: "byo" | "dorks-hosted" } | null> {
  const creds = await simulatorCredentials(env, orgId);
  return creds ? { rc: runcloudClient({ apiKey: creds.apiKey, baseUrl: creds.baseUrl }), billing: creds.billing } : null;
}

const openLease = (env: RuntimeEnv, sessionId: string) =>
  env.DB.prepare("select resource_id, expires_at from runtime_usage where session_id = ? and kind = 'simulator' and ended_at is null order by started_at desc limit 1")
    .bind(sessionId)
    .first<{ resource_id: string; expires_at: number }>();

const asError = (e: unknown) => {
  if (e instanceof RunCloudError) {
    if (e.status === 401 || e.status === 403) return new SimulatorError(412, "failed", "Run Cloud refused the team's key: connect it again in Settings › Connections.");
    if (e.status === 429) return new SimulatorError(429, "capacity", e.message);
    return new SimulatorError(502, "failed", e.message);
  }
  return e;
};

function toLease(s: IosSession, expiresAt: number, model: IosModel): Lease | null {
  return s.status === "active" ? { instanceId: s.id, model, streamUrl: s.url ?? null, expiresAt } : null;
}

async function leaseOf(rc: RunCloudClient, id: string, expiresAt: number): Promise<Lease | null> {
  const s = await rc.getIos(id).catch((e) => (e instanceof RunCloudError && e.status === 404 ? null : Promise.reject(e)));
  return s ? toLease(s, expiresAt, "iphone") : null;
}

const base64 = (bytes: Uint8Array) => {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};

const unit = (n: unknown) => typeof n === "number" && n >= 0 && n <= 1;

/** One batch action from the agent (Run Cloud's interaction shape, plus `openUrl` and `wait`), checked before it is sent. */
function toInteraction(a: Record<string, unknown>): Interaction | { action: "openUrl"; url: string } | { action: "wait"; ms: number } {
  const bad = (m: string) => new SimulatorError(400, "invalid", `${String(a.action)}: ${m}`);
  switch (a.action) {
    case "tap":
      if (!unit(a.x) || !unit(a.y)) throw bad("x and y are fractions of the screen from 0 to 1 (0,0 is the top left)");
      return { action: "tap", x: a.x as number, y: a.y as number };
    case "swipe": {
      const f = a.from as { x?: unknown; y?: unknown } | undefined;
      const t = a.to as { x?: unknown; y?: unknown } | undefined;
      if (!f || !t || !unit(f.x) || !unit(f.y) || !unit(t.x) || !unit(t.y)) throw bad("from and to are {x, y} fractions of the screen from 0 to 1");
      return { action: "swipe", from: f as { x: number; y: number }, to: t as { x: number; y: number }, ...(typeof a.durationMs === "number" ? { durationMs: a.durationMs } : {}) };
    }
    case "scroll":
      return {
        action: "scroll",
        ...(typeof a.x === "number" ? { x: a.x } : {}),
        ...(typeof a.y === "number" ? { y: a.y } : {}),
        ...(typeof a.dx === "number" ? { dx: a.dx } : {}),
        ...(typeof a.dy === "number" ? { dy: a.dy } : {}),
        ...(typeof a.deltaX === "number" ? { deltaX: a.deltaX } : {}),
        ...(typeof a.deltaY === "number" ? { deltaY: a.deltaY } : {}),
      };
    case "typeText":
      if (typeof a.text !== "string" || !a.text || a.text.length > 10_000) throw bad("text must be 1 to 10,000 characters");
      return { action: "typeText", text: a.text };
    case "pressKey":
      if (typeof a.key !== "string" || !a.key) throw bad("key is required");
      return { action: "pressKey", key: a.key, ...(Array.isArray(a.modifiers) ? { modifiers: a.modifiers.map(String) } : {}) };
    case "pressButton":
      if (typeof a.button !== "string" || !a.button) throw bad("button is required (home, lock, siri...)");
      return { action: "pressButton", button: a.button };
    case "rotate":
      if (typeof a.orientation !== "string") throw bad("orientation is required");
      return { action: "rotate", orientation: a.orientation };
    case "reload":
      return { action: "reload" };
    case "openUrl":
      if (typeof a.url !== "string" || !a.url) throw bad("url is required");
      return { action: "openUrl", url: a.url };
    case "wait":
      return { action: "wait", ms: Math.max(0, Math.min(10_000, Number(a.ms) || 1000)) };
  }
  throw bad("unknown action (tap, swipe, scroll, typeText, pressKey, pressButton, rotate, reload, openUrl, wait)");
}

/**
 * The `simulator` op: {action: status | lease | release | upload | finalize | install | screenshot | use | logs | build_prepare | build_start | build_get | build_list, ...}.
 * Build actions run without a lease (Run Cloud Xcode builds are free and happen before booting a billed simulator).
 */
export async function simulatorOp(env: RuntimesEnv, s: SessionRow, args: Record<string, unknown>) {
  const row = await env.DB.prepare("select location, state, archived from runtime_sessions where id = ?").bind(s.id).first<{ location: string | null; state: string; archived: number }>();
  if (row?.location === "mac") throw new SimulatorError(409, "not_available", "A Mac worker has Xcode's own simulators: use xcrun simctl instead.");
  if (row?.location === "local") throw new SimulatorError(409, "not_available", "A local worker has no hosted simulators.");
  const action = args.action;
  const client = await clientFor(env, s.org_id);
  try {
    if (action === "status") {
      const open = await openLease(env, s.id);
      return { connected: !!client, billing: client?.billing ?? null, lease: open && client ? await leaseOf(client.rc, open.resource_id, open.expires_at) : null };
    }
    if (!client) throw new SimulatorError(412, "onboarding_incomplete", NO_KEY);
    const { rc } = client;
    if (action === "build_prepare") {
      const request = toXcodeRequest(args.request);
      const sourceUpload = toSourceUpload(args.sourceUpload);
      const idempotencyKey = safeName(args.idempotencyKey, 128) ?? `dorks-${s.id.slice(0, 8)}-${crypto.randomUUID()}`;
      const target = await rc.prepareXcodeSourceUpload({ request, sourceUpload }, idempotencyKey);
      return { idempotencyKey, request, sourceUpload, upload: { url: target.url, headers: target.headers ?? {} } };
    }
    if (action === "build_start") {
      const request = toXcodeRequest(args.request);
      const sourceUpload = toSourceUpload(args.sourceUpload);
      const idempotencyKey = safeName(args.idempotencyKey, 128);
      if (!idempotencyKey) throw new SimulatorError(400, "invalid", "idempotencyKey is required");
      const build = await rc.createXcodeBuild({ request, sourceUpload }, idempotencyKey);
      return { build };
    }
    if (action === "build_get") {
      const buildId = safeName(args.buildId, 120);
      if (!buildId || buildId.includes("/")) throw new SimulatorError(400, "invalid", "buildId is required");
      const build = await rc.getXcodeBuild(buildId);
      let logTail: string | null = null;
      if (args.logs === true || build.status === "failed") {
        const chunk = await rc.xcodeBuildLogs(buildId, 0).catch(() => null);
        if (chunk?.text) logTail = chunk.text.slice(-MAX_BUILD_LOG_CHARS);
      }
      return { build, logTail };
    }
    if (action === "build_list") {
      const limit = typeof args.limit === "number" ? Math.max(1, Math.min(50, Math.trunc(args.limit))) : 20;
      const list = await rc.listXcodeBuilds(limit);
      return { items: Array.isArray(list?.items) ? list.items : [] };
    }
    if (action === "lease") {
      if (!row || row.archived || (row.state !== "working" && row.state !== "idle")) throw new SimulatorError(409, "sleeping", "This worker is asleep");
      const open = await openLease(env, s.id);
      if (open) {
        const lease = await leaseOf(rc, open.resource_id, open.expires_at);
        if (lease) return { lease, reused: true };
        await endUsage(env, open.resource_id); // Run Cloud ended it on its own (idle or hard timeout)
      }
      const member = await sessionMember(env, s.id);
      await checkCaps(env, "simulator", member?.userId ?? null, s.id).catch((e) => Promise.reject(e instanceof RuntimeCapError ? new SimulatorError(429, e.code, e.message) : e));
      const caps = capsFor(env, "simulator");
      const model: IosModel = args.model === "ipad" ? "ipad" : "iphone";
      const placementAssetId = safeName(args.placementAssetId, 120);
      const zone = safeName(args.zone, 80);
      const installAssets = Array.isArray(args.installAssets)
        ? args.installAssets
            .map((a) => safeName(a, 120))
            .filter((a): a is string => !!a)
            .slice(0, 5)
        : undefined;
      const made = await rc.createIos({
        model,
        displayName: `dorks ${s.id.slice(0, 8)}`,
        inactivityTimeout: SIMULATOR_IDLE,
        hardTimeout: `${caps.maxMinutes}m`,
        ...(placementAssetId ? { placementAssetId } : {}),
        ...(zone ? { zone } : {}),
        ...(installAssets?.length ? { installAssets } : {}),
      });
      const expiresAt = Date.now() + caps.maxMinutes * 60_000;
      await startUsage(env, { orgId: s.org_id, userId: member?.userId ?? null, sessionId: s.id, kind: "simulator", billing: client.billing, resourceId: made.id, expiresAt });
      const lease = toLease(made, expiresAt, model);
      if (!lease) {
        await release(env, rc, made.id);
        throw new SimulatorError(502, "failed", "Run Cloud's simulator did not come up.");
      }
      return { lease, reused: false };
    }
    if (action === "release") {
      const open = await openLease(env, s.id);
      if (open) await release(env, rc, open.resource_id);
      return { released: !!open };
    }
    const open = await openLease(env, s.id);
    if (!open) throw new SimulatorError(409, "no_lease", "Lease a simulator first (simulator_lease).");
    const id = open.resource_id;
    if (action === "upload") {
      // The box hashes the file, so the upload goes box -> Run Cloud's storage and never through this Worker.
      const byteSize = Number(args.byteSize);
      const md5 = String(args.md5 ?? "");
      if (!Number.isFinite(byteSize) || byteSize <= 0 || !/^[0-9a-f]{32}$/i.test(md5)) throw new SimulatorError(400, "invalid", "byteSize and md5 are required");
      const filename = typeof args.name === "string" ? args.name.replace(/[^A-Za-z0-9._-]/g, "_").slice(-80) : "app.tar.gz";
      const r = await rc.prepareAsset({ filename, name: `dorks-${s.id.slice(0, 8)}-${Date.now()}`, byteSize, md5: md5.toLowerCase() });
      return { assetId: r.asset.id, reused: !!r.reused || !r.upload, upload: r.upload ? { url: r.upload.url, headers: r.upload.headers ?? {}, finalizeUrl: r.upload.finalizeUrl ?? null } : null };
    }
    if (action === "finalize") {
      if (typeof args.assetId !== "string") throw new SimulatorError(400, "invalid", "assetId is required");
      const r = await rc.finalizeAsset(typeof args.finalizeUrl === "string" && args.finalizeUrl.startsWith("/run-cloud/") ? args.finalizeUrl : args.assetId, String(args.md5 ?? ""));
      return { assetId: r.asset?.id ?? args.assetId };
    }
    if (action === "install") {
      if (typeof args.assetId !== "string") throw new SimulatorError(400, "invalid", "assetId is required");
      return { result: await rc.install(id, args.assetId) };
    }
    if (action === "screenshot") {
      const [png, tree] = await Promise.all([rc.screenshot(id), rc.accessibility(id).catch(() => null)]);
      return { png: base64(png), accessibility: tree };
    }
    if (action === "use") {
      const list = Array.isArray(args.actions) ? (args.actions as Record<string, unknown>[]) : [];
      if (!list.length || list.length > MAX_ACTIONS) throw new SimulatorError(400, "invalid", `actions must hold 1 to ${MAX_ACTIONS} actions`);
      const steps = list.map((a) => toInteraction(a ?? {}));
      const done: unknown[] = [];
      for (const step of steps) {
        if (step.action === "wait") await new Promise((r) => setTimeout(r, step.ms));
        else if (step.action === "openUrl") await rc.openUrl(id, step.url);
        else await rc.interact(id, step);
        done.push({ action: step.action, ok: true });
      }
      return { done };
    }
    if (action === "logs") return { logs: await rc.logs(id, typeof args.tail === "number" ? Math.max(1, Math.min(1000, args.tail)) : 200) };
  } catch (e) {
    throw asError(e);
  }
  throw new SimulatorError(400, "invalid", "action must be status, lease, release, upload, finalize, install, screenshot, use, logs, build_prepare, build_start, build_get or build_list");
}

export async function readXcodeBuild(
  env: RuntimesEnv,
  orgId: string,
  buildId: string,
): Promise<{ build: Awaited<ReturnType<RunCloudClient["getXcodeBuild"]>>; logTail: string | null } | "missing" | "unconfigured" | null> {
  const client = await clientFor(env, orgId);
  if (!client) return "unconfigured";
  try {
    const build = await client.rc.getXcodeBuild(buildId);
    let logTail: string | null = null;
    if (build.status === "failed") {
      const chunk = await client.rc.xcodeBuildLogs(buildId, 0).catch(() => null);
      if (chunk?.text) logTail = chunk.text.slice(-MAX_BUILD_LOG_CHARS);
    }
    return { build, logTail };
  } catch (e) {
    if (e instanceof RunCloudError && e.status === 404) return "missing";
    return null;
  }
}

async function release(env: RuntimeEnv, rc: RunCloudClient, id: string) {
  await rc.deleteIos(id);
  await endUsage(env, id);
}

/** A worker that sleeps or is deleted lets its simulator go (jobs.ts pause and destroy). Never throws: the sweep retries. */
export async function releaseSessionSimulators(env: RuntimesEnv, orgId: string, sessionId: string) {
  const { results } = await env.DB.prepare("select resource_id from runtime_usage where session_id = ? and kind = 'simulator' and ended_at is null").bind(sessionId).all<{ resource_id: string }>();
  if (!results.length) return;
  const client = await clientFor(env, orgId).catch(() => null);
  for (const r of results) {
    try {
      if (client) await client.rc.deleteIos(r.resource_id);
      await endUsage(env, r.resource_id);
    } catch (e) {
      console.error(`simulator ${sessionId.slice(0, 8)}: release failed, the sweep retries`, e instanceof Error ? e.message.slice(0, 200) : e);
    }
  }
}

/**
 * The minute cron (index.ts): paid minutes nothing else ends. A row past its provider's own end (Namespace's deadline, Run Cloud's hard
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
