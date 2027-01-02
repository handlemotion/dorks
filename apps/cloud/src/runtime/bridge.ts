// The bridge's endpoints (docs/org-runtime.md phase 4; the contract is handlemotion/dorks docs/architecture.md, "Cloud sessions"):
// a cloud session's bridge (S2Transport) appends its transcript to s2 and tails its commands there, and calls this Worker over
// HTTPS for the rest. The Worker holds no socket.
//
//   POST /v1/bridge/:id/connect  {}        -> fence + s2 grant, and a fetch_configure command (as apps/server's connect queues one)
//   POST /v1/bridge/:id/token    {}        -> {token, expiresAt}
//   POST /v1/bridge/:id/state    {frames}  -> {}: lifecycle frames into D1 through dispatch; {frames: []} is the heartbeat
//   POST /v1/bridge/:id/rpc      {op,args} -> {result}
//
// Auth: `authorization: DorksBridge <ts>.<proof>`, the per-session secret (bridgeSecret(BRIDGE_SECRET_KEY, id), handed to the box
// at create) over the method, path and body (packages/shared/src/bridgeProof.ts). Refusals are AppError bodies: `forbidden` stops the bridge (bad proof,
// session gone), `sleeping` makes it exit (the session sleeps or is archived: its box is about to pause).
import { Effect } from "effect";
import { BOX_ID, makeBoatCall, SESSION_LIFETIME_SECONDS } from "@dorks/core/boatHttp";
import { boatOptionsFor, type Provider } from "./jobs";
import { Hono, type Context } from "hono";
import { createMiddleware } from "hono/factory";
import { realtimeFromEnv, S2Error } from "../realtime/index.ts";
import { fail } from "../util";
import { bridgeSecret, type Input } from "./core";
import type { RuntimeEnv } from "./env";
import { checkHttpProof, checkProof, HTTP_PROOF_SKEW_MS, MAX_SHARED_FILE_BYTES, turnDeath, turnDiedMessage } from "@dorks/shared";
import { isNerdBoxId, keepNerdContainerAlive, nerdStateKey } from "./nerdContainerRef";
import { DEFAULT_CLAUDE_MODEL } from "@dorks/shared/claudeModels";
import { dispatch, getSession, type Patch, type SessionRow } from "./lifecycle";
import { DEVIN_CREDENTIALS, devinCredentials } from "./devin";
import { getSecret, secretNames } from "./secrets";
import { ANTIGRAVITY_SECRETS, ANTIGRAVITY_TOKEN, antigravityReady, antigravityToken, rememberModels } from "./antigravity";
import { CODEX_AUTH, CODEX_OFF, codexAuth, CodexError, hostedCodexOn, rememberCodexModels } from "./codex";
import { credentialOrg, sessionMember, type Agent } from "./agentAccounts";
import { rosterGuide } from "./roster";
import { askForClaude, automationRunner, memberClaudeToken } from "./claudeSignIn";
import { sessionCard } from "./chatCards";
import { mcpServerConfigs } from "./mcp";
import { CommentError, commentOp } from "./comments";
import { mcpAccessToken } from "./mcpOAuth";
import { OAuthError } from "./mcpOAuthFlow";
import { storeFiles } from "./files";
import { FileError, shareFile } from "./sharedFiles";
import { cleanAgentCommands, cleanAgentModels } from "./sessionChoices";
import { cleanModels as cleanCodexModels } from "./codexAuth.ts";
import { InputError, inputOp } from "./inputs";
import { LocalError, localOp } from "./local";
import { VaultError, vaultOp } from "./vault";
import { GithubOpError, sessionGithub, subscribePr, unsubscribePr } from "./github";
import { runWaitOp } from "./runWaits";
import { WaitError, waitOp } from "./waits";
import { GithubAppError } from "../github/app";
import { buildOp } from "./buildAgent";
import { buildVarValues, getBuild } from "./builds";
import { BuildError } from "./buildSpec";
import { branchEnv } from "../prodlike/store";
import { telemetryOp, TelemetryError, tracesEnv } from "../prodlike/traces";
import { GateError } from "../prodlike/access";
import { candidateVerificationOp } from "../prodlike/candidateVerification";
import { getImage, ImageError, keepIcon, keepImage, shareImage } from "./chatImages";
import { linkCard, LinkError } from "./linkCards";
import { hidePreviews, PreviewError, showPreview } from "./previews";
import { skillBundle, skillBundles, SkillError, skillRefs } from "./skills";
import { ShipError, shipOp } from "./ships";
import { DebugError, debugOp } from "./debugging";
import { FeedbackError, feedbackOp } from "./feedback";
import { CrewError, crewOp, crewRoleOfSession, reportTurnLater } from "./crew";
import { jobOp } from "../automations/jobTools";
import { requestResize, resizeConfigOf, resizeFrame } from "./resize";
import { AutomationError } from "../automations/store";
import { SimulatorError, simulatorOp } from "./simulators";
import { SelfConfigError, selfOp } from "./selfConfig";
import { PrError } from "./pullRequest";
import { subscriptionView } from "./prState";
import { sessionSubscriptions } from "./prStore";
import { pushTurnLater } from "./push";
import { recordProviderUsage } from "./providerUsage";

type BridgeEnv = { Bindings: Env; Variables: { session: SessionRow; body: string } };
export const bridgeRoutes = new Hono<BridgeEnv>();
const renv = (c: Context<BridgeEnv>) => c.env as RuntimeEnv;

/** The session named by :id, if the request proves its bridge secret. Unknown, deleted and unproven are all `forbidden`. */
const bridgeAuth = createMiddleware<BridgeEnv>(async (c, next) => {
  const env = renv(c);
  const id = c.req.param("id")!;
  const forbidden = () => fail(403, "forbidden", "Not this worker's bridge");
  if (!env.BRIDGE_SECRET_KEY) return fail(503, "not_configured", "BRIDGE_SECRET_KEY is not set");
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return forbidden();
  const body = await c.req.text();
  const path = new URL(c.req.url).pathname;
  if (!(await checkHttpProof(await bridgeSecret(env.BRIDGE_SECRET_KEY, id), c.req.header("authorization") ?? null, { method: c.req.method, path, body }))) return forbidden();
  const s = await getSession(env, id);
  if (!s || s.deleting) return forbidden();
  // A deleted org's sessions may outlive it until the runtime's cleanup runs: their bridges get nothing (no configure secrets,
  // no s2 grant that would recreate the org's deleted streams).
  const org = await env.DB.prepare('select 1 as ok from "organization" where id = ?').bind(s.org_id).first<{ ok: number }>();
  if (!org) return forbidden();
  c.set("session", s);
  c.set("body", body);
  // Liveness for the cron's lost-bridge check (timers.ts): at most one write per 20 s per session, heartbeats included.
  const now = Date.now();
  if (!s.bridge_seen_at || now - s.bridge_seen_at > 20_000)
    await env.DB.prepare("update runtime_sessions set bridge_seen_at = ? where id = ?")
      .bind(now, id)
      .run()
      .catch(() => {});
  await next();
});

// Plain UPDATEs below (title, preview, the agent's session id) are not machine state; each bumps `version` so a concurrent
// dispatch (compare-and-set on version) reads the row again instead of overwriting them.

const json = <T>(c: Context<BridgeEnv>): T | null => {
  try {
    return JSON.parse(c.get("body") || "{}") as T;
  } catch {
    return null;
  }
};

const s2Fail = (e: unknown) => {
  if (e instanceof S2Error) {
    console.error("bridge: s2", e.message);
    return fail(502, "unavailable", `s2 refused: ${e.code}`);
  }
  throw e;
};

/** A sleeping or archived session's bridge exits instead of reconnecting (its box is being paused). */
const asleep = (s: SessionRow) => s.state === "sleeping" || !!s.archived;

/**
 * A (re)starting bridge: fences `events` with a fresh token (the previous bridge's appends then get 412), issues its s2 token
 * (append, read, check-tail on the session's prefix, 1 h) and appends a fetch_configure command.
 */
bridgeRoutes.post("/v1/bridge/:id/connect", bridgeAuth, async (c) => {
  const rt = realtimeFromEnv(renv(c));
  if (!rt) return fail(503, "not_configured", "Realtime (s2) is not configured");
  const s = c.get("session");
  if (asleep(s)) return fail(409, "sleeping", "This worker is asleep");
  try {
    // The box's first contact (stall.ts tells "never reached us" from "connected, never ready" with it); a reconnect keeps the first.
    // Written beside the s2 calls, not after them: the bridge has reached us either way.
    const contact = renv(c).DB.prepare("update runtime_sessions set bridge_connected_at = coalesce(bridge_connected_at, ?) where id = ?").bind(Date.now(), s.id).run();
    contact.catch(() => {});
    const grant = await rt.bridgeConnect(s.org_id, s.id, { command: { cid: `cfg-${crypto.randomUUID().replaceAll("-", "")}`, body: JSON.stringify({ t: "fetch_configure" }), by: "worker" } });
    await contact;
    console.log(`bridge ${s.id.slice(0, 8)}: connected (${s.state}), fenced, fetch_configure queued`);
    return c.json(grant);
  } catch (e) {
    return s2Fail(e);
  }
});

/** A fresh s2 token for the same streams, without re-fencing. */
bridgeRoutes.post("/v1/bridge/:id/token", bridgeAuth, async (c) => {
  const rt = realtimeFromEnv(renv(c));
  if (!rt) return fail(503, "not_configured", "Realtime (s2) is not configured");
  const s = c.get("session");
  try {
    return c.json(await rt.bridgeToken(s.org_id, s.id));
  } catch (e) {
    return s2Fail(e);
  }
});

export type Frame = {
  t?: unknown;
  id?: unknown;
  text?: unknown;
  sessionId?: unknown;
  model?: unknown;
  paths?: unknown;
  truncated?: unknown;
  quiet?: unknown;
  turn?: unknown;
  code?: unknown;
  signal?: unknown;
  death?: unknown;
  attempt?: unknown;
};

/**
 * Why the agent is gone, as the session's error: a turn that died and could not be restarted says so in plain words (@dorks/shared
 * turnDeath.ts); any other exit names its signal or code. It stays on the session (`last_error`), where the chat, the sidebar and
 * the coordinator's dork_list read it without a debug ID.
 */
function exitReason(f: Frame): string {
  const death = turnDeath.safeParse(f.death);
  if (death.success) return turnDiedMessage(death.data);
  return `The agent stopped unexpectedly (${typeof f.signal === "string" ? f.signal.slice(0, 20) : `exit code ${typeof f.code === "number" ? f.code : "unknown"}`}).`;
}

/** Frames that are machine inputs. */
const INPUTS: Record<string, Input["t"]> = { ready: "agent_ready", turn_started: "turn_started", turn_idle: "turn_idle", agent_exited: "agent_exited" };
/** Command ids the Worker itself queues (not messages): acking them consumes no user message. */
const isWorkerCommand = (id: string) => id.startsWith("cfg-");

/**
 * {frames}: the bridge's push frames other than events, plus what it derives from the stream (session, turn_started, turn_idle,
 * preview), in order, sent after the events before them are durable. Inputs go through dispatch (the lifecycle's compare-and-set);
 * an ack of a message clears `queued` on the next one; the latest preview rides on turn_idle; the agent's session id and model are
 * kept for configure's resume. Unknown frames are ignored (newer bridges). dispatch invalidates the org feed after each
 * transition; the plain updates here (title, preview) send one invalidation of their own.
 */
bridgeRoutes.post("/v1/bridge/:id/state", bridgeAuth, async (c) => {
  const env = renv(c);
  const s = c.get("session");
  const body = json<{ frames?: unknown; agentWorking?: unknown }>(c);
  if (!body || !Array.isArray(body.frames)) return fail(400, "invalid", "Expected {frames: [...]}");
  const r = await applyFrames(env, s, body.frames as Frame[], body.agentWorking);
  if (r.deleted) return fail(403, "forbidden", "This worker was deleted");
  return c.json({});
});

/**
 * What a bridge's state frames do to its session (POST /v1/bridge/:id/state): machine inputs through dispatch, acks, preview, title,
 * model menus. The route calls it for a box's bridge; a pi dork's brain (brain.ts) calls it directly, as its own bridge.
 */
export async function applyFrames(env: RuntimeEnv, s: SessionRow & { box_provider?: Provider }, frames: Frame[], agentWorking?: unknown): Promise<{ deleted?: true }> {
  let changed = false;
  let consumedMessage = false;
  let tookMessage = false;
  let preview: string | undefined;
  for (const f of frames) {
    // A resize of the box (src/runtime/resize.ts): the bridge saved its checkpoint, or is ready on the new machine.
    if (f.t === "checkpointed" || f.t === "ready") await resizeFrame(env, s, f);
    if (f.t === "ack" && typeof f.id === "string" && !isWorkerCommand(f.id)) consumedMessage = tookMessage = true;
    else if (f.t === "preview" && typeof f.text === "string") preview = f.text.slice(0, 280);
    else if (f.t === "session" && typeof f.sessionId === "string") {
      await env.DB.prepare("update runtime_sessions set agent_session_id = ?, agent_model = coalesce(?, agent_model), version = version + 1 where id = ?")
        .bind(f.sessionId.slice(0, 200), typeof f.model === "string" ? f.model.slice(0, 100) : null, s.id)
        .run();
    } else if (f.t === "agent_models") {
      // The session's model menu (apps/server keeps them as the dork's modelChoices) and the effort the agent started with.
      const m = f as { models?: unknown; effort?: unknown };
      await env.DB.prepare("update runtime_sessions set model_choices = ?, agent_effort = ?, version = version + 1 where id = ?")
        .bind(JSON.stringify(cleanAgentModels(m.models)), typeof m.effort === "string" ? m.effort.slice(0, 20) : null, s.id)
        .run();
      changed = true;
      // What agy lists for the org's account, for the next session's menu (Claude's list is not kept per org).
      // Kept for the subscription the session signed in with (src/runtime/agentAccounts.ts): the team's or the member's own.
      const p = await env.DB.prepare("select provider, account_user_id from runtime_sessions where id = ?").bind(s.id).first<{ provider: string; account_user_id: string | null }>();
      const of = p && (p.provider === "antigravity" || p.provider === "codex") ? await credentialOrg(env, s.org_id, p.account_user_id, p.provider) : null;
      if (of && p?.provider === "antigravity") await rememberModels(env, of, (f as { models?: unknown }).models);
      // Codex: the ChatGPT plan's models (`model/list`), as the Mac keeps them for new sessions (services/models.ts).
      else if (of && p?.provider === "codex") await rememberCodexModels(env, of, (f as { models?: unknown }).models);
    } else if (f.t === "agent_commands") {
      // The slash commands and skills the agent offers, for the composer's `/` menu (GET /dorks/:id `commands`).
      await env.DB.prepare("update runtime_sessions set agent_commands = ?, version = version + 1 where id = ?")
        .bind(JSON.stringify(cleanAgentCommands((f as { commands?: unknown }).commands)), s.id)
        .run();
      changed = true;
    } else if (f.t === "codex_models") {
      // Codex stopped on a model the ChatGPT plan lacks: the ones it offers, for POST /dorks/:id/codex-model.
      if (s.provider === "codex") {
        const models = cleanCodexModels((f as { models?: unknown }).models).map((m) => ({ model: m.model, efforts: m.efforts }));
        await env.DB.prepare("update runtime_sessions set codex_model_choices = ?, version = version + 1 where id = ?").bind(JSON.stringify(models), s.id).run();
        changed = true;
      }
    } else if (f.t === "flushed" || f.t === "codex_issue") {
      // flushed answers a flush command, which this Worker's pause does not send (src/runtime/jobs.ts pauses the box directly).
      // codex_issue's error event is already in the transcript: the bridge writes it to `events` (s2 normalize.ts noteFor).
    } else if (f.t === "turn_recovered") {
      // A turn died and the bridge restarted it (its line is in the transcript): kept in the logs with its cause.
      console.log(`bridge ${s.id.slice(0, 8)}: turn restarted (${String(f.attempt)}): ${JSON.stringify(f.death ?? null).slice(0, 400)}`);
    } else if (f.t === "files") {
      await storeFiles(env, s.id, f); // the `@` menu's listing (src/runtime/files.ts); clients search it on demand
    } else if (f.t === "provider_usage") {
      // Passive subscription quota reported by an unmodified agent CLI (Claude rate_limit_event, Antigravity `agy usage --json`).
      const u = f as { provider?: unknown; snapshot?: unknown };
      if (u.provider === "claude" || u.provider === "google") {
        const p = await env.DB.prepare("select account_user_id from runtime_sessions where id = ?").bind(s.id).first<{ account_user_id: string | null }>();
        const of = await credentialOrg(env, s.org_id, p?.account_user_id ?? null, u.provider === "google" ? "antigravity" : "claude");
        if (of) await recordProviderUsage(env, of, u.provider, u.snapshot).catch(() => {});
      }
    } else if (f.t === "title" && typeof f.text === "string" && f.text.trim()) {
      // @dorks/shared's {t: "title", text}. Only replaces the first-message placeholder: a name the user typed always wins.
      const r = await env.DB.prepare("update runtime_sessions set title = ?, name_from = null, version = version + 1 where id = ? and name_from is not null")
        .bind(f.text.replace(/\s+/g, " ").trim().slice(0, 120), s.id)
        .run();
      if (r.meta.changes) changed = true;
    } else if (typeof f.t === "string" && INPUTS[f.t]) {
      // A fresh Codex agent runs a model the plan has: the choices of a stop on one it lacked are done (apps/server's ready).
      if (f.t === "ready" && s.provider === "codex")
        await env.DB.prepare("update runtime_sessions set codex_model_choices = null, version = version + 1 where id = ? and codex_model_choices is not null").bind(s.id).run();
      const patch: Patch = {};
      if (f.t === "agent_exited") {
        patch.error = exitReason(f);
        console.log(`bridge ${s.id.slice(0, 8)}: agent exited: ${patch.error} ${JSON.stringify(f.death ?? null).slice(0, 400)}`);
      }
      if (consumedMessage) ((patch.queued = false), (consumedMessage = false));
      if (f.t === "turn_idle" && preview !== undefined) ((patch.preview = preview), (preview = undefined));
      // A turn that said nothing (`(pass)`, `NOTHING NEW`: the bridge's normalize.ts) leaves the chat read.
      if (f.t === "turn_idle" && f.quiet === true) patch.quiet = true;
      // A worker's status note (src/runtime/crew.ts status_set) lasts its turn; its "needs you" lasts until it takes a message.
      if (f.t === "turn_idle" || patch.queued === false)
        await env.DB.prepare(
          `update runtime_sessions set ${f.t === "turn_idle" ? "status_note = null" : "needs_you = null"}, version = version + 1 where id = ? and ${f.t === "turn_idle" ? "status_note" : "needs_you"} is not null`,
        )
          .bind(s.id)
          .run();
      const r = await dispatch(env, s.id, { t: INPUTS[f.t] } as Input, patch);
      if (!r) return { deleted: true }; // dispatch publishes its own feed invalidation
      // A nerd's worker reports each finished turn to it (src/runtime/crew.ts); its transcript is durable before this frame.
      if (f.t === "turn_idle") reportTurnLater(env, s.id);
      // A dork's turn goes to its owner's phones (src/runtime/push.ts decides: only a dork, never a worker, once per turn).
      if (f.t === "turn_idle") pushTurnLater(env, s.id, f.quiet === true);
    }
  }
  // The latest preview with no turn_idle after it in this batch (the bridge sends a turn's frames as they come): kept as is.
  if (preview !== undefined) {
    await env.DB.prepare("update runtime_sessions set preview = ?, version = version + 1 where id = ? and deleting = 0").bind(preview, s.id).run();
    changed = true;
  }
  // A message was taken and no frame after it carried that: the agent has it, so a turn is starting.
  if (consumedMessage) {
    await env.DB.prepare("update runtime_sessions set needs_you = null, version = version + 1 where id = ? and needs_you is not null").bind(s.id).run();
    await dispatch(env, s.id, { t: "turn_started" }, { queued: false });
  }
  // A move to another runtime (agentSwitch.ts) is done once the new one takes a message: the picker stops saying it is on its way.
  if (tookMessage) {
    const r = await env.DB.prepare("update runtime_sessions set switch_pending = 0, version = version + 1 where id = ? and switch_pending = 1").bind(s.id).run();
    if (r.meta.changes) changed = true;
  }
  // Older bridges send an empty heartbeat without agentWorking. Their authenticated heartbeat
  // plus the lifecycle's working state keeps an in-flight turn alive during rollout.
  if (agentWorking === true || (agentWorking === undefined && !frames.length))
    await renewWorkingSandbox(env, s).catch(() => console.error("Boat active session renewal failed; retrying on the next heartbeat"));
  if (changed) await publish(env, s);
  return {};
}

async function renewWorkingSandbox(env: RuntimeEnv, s: SessionRow & { box_provider?: Provider }) {
  const now = Date.now();
  if (s.state !== "working" || s.archived || s.resizing || !s.box_id || now - (s.boat_renewed_at ?? 0) < 5 * 60_000) return;
  if (s.box_provider === "container" || isNerdBoxId(s.box_id)) {
    await keepNerdContainerAlive(env, s.id);
    await env.DB.prepare("update runtime_sessions set boat_renewed_at = ? where id = ? and box_id = ?").bind(now, s.id, s.box_id).run();
    return;
  }
  if (!BOX_ID.test(s.box_id)) return;
  const call = makeBoatCall(await boatOptionsFor(env, s.org_id, s.box_provider));
  await Effect.runPromise(call("renew active sandbox", "PATCH", `/sandboxes/${s.box_id}`, { body: { ttlSeconds: SESSION_LIFETIME_SECONDS } }));
  await env.DB.prepare("update runtime_sessions set boat_renewed_at = ? where id = ? and box_id = ?").bind(now, s.id, s.box_id).run();
}

const MAX_STATE_ARCHIVE_BYTES = 128 * 1024 * 1024;
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");

/**
 * Safety-net R2 state archive upload for coordinator containers (`apps/cloud/container/entrypoint.mjs` on unexpected SIGTERM):
 * verifies the same `DorksBridge <ts>.<proof>` HMAC over the raw binary `.tar.gz` body and writes it to `NERD_STATE`.
 */
bridgeRoutes.put("/v1/bridge/:id/state-archive", async (c) => {
  const env = renv(c);
  const id = c.req.param("id")!;
  const forbidden = () => fail(403, "forbidden", "Not this worker's bridge");
  if (!env.BRIDGE_SECRET_KEY) return fail(503, "not_configured", "BRIDGE_SECRET_KEY is not set");
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return forbidden();
  const auth = c.req.header("authorization") ?? "";
  const m = /^DorksBridge (\d{1,16})\.([0-9a-f]{64})$/.exec(auth);
  if (!m || Math.abs(Date.now() - Number(m[1])) > HTTP_PROOF_SKEW_MS) return forbidden();
  const bytes = await c.req.arrayBuffer();
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_STATE_ARCHIVE_BYTES) return fail(400, "invalid", "Invalid state archive size");
  const path = new URL(c.req.url).pathname;
  const digest = `PUT ${path} ${hex(await crypto.subtle.digest("SHA-256", bytes))}`;
  if (!(await checkProof(await bridgeSecret(env.BRIDGE_SECRET_KEY, id), "bridge", m[1]!, digest, m[2]!))) return forbidden();
  const s = (await getSession(env, id)) as (SessionRow & { box_provider?: Provider | null }) | null;
  if (!s || s.deleting) return forbidden();
  if (s.box_provider !== "container" && !isNerdBoxId(s.box_id)) return fail(403, "forbidden", "Not a container dork");
  const org = await env.DB.prepare('select 1 as ok from "organization" where id = ?').bind(s.org_id).first<{ ok: number }>();
  if (!org) return forbidden();
  const bucket = (env as unknown as { NERD_STATE?: R2Bucket }).NERD_STATE;
  if (!bucket) return fail(503, "not_configured", "NERD_STATE R2 bucket is not configured");
  await bucket.put(nerdStateKey(s.org_id, s.id), bytes, { httpMetadata: { contentType: "application/gzip" } });
  return c.json({ ok: true, bytes: bytes.byteLength });
});

/** The agent's file_share: the raw bytes of a file for the user, signed like every bridge call -> {id, name, size} (src/runtime/sharedFiles.ts). */
bridgeRoutes.put("/v1/bridge/:id/files/:name", async (c) => {
  const env = renv(c);
  const id = c.req.param("id");
  const forbidden = () => fail(403, "forbidden", "Not this worker's bridge");
  if (!env.BRIDGE_SECRET_KEY) return fail(503, "not_configured", "BRIDGE_SECRET_KEY is not set");
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return forbidden();
  if (Number(c.req.header("content-length") ?? 0) > MAX_SHARED_FILE_BYTES) return fail(413, "too_large", "Files can be at most 25 MB");
  const body = new Uint8Array(await c.req.arrayBuffer());
  const path = new URL(c.req.url).pathname;
  if (!(await checkHttpProof(await bridgeSecret(env.BRIDGE_SECRET_KEY, id), c.req.header("authorization") ?? null, { method: "PUT", path, body }))) return forbidden();
  const s = await getSession(env, id);
  if (!s || s.deleting) return forbidden();
  const org = await env.DB.prepare('select 1 as ok from "organization" where id = ?').bind(s.org_id).first<{ ok: number }>();
  if (!org) return forbidden();
  try {
    return c.json(await shareFile(env, s.org_id, s.id, c.req.param("name"), body));
  } catch (e) {
    if (e instanceof FileError) return fail(e.status, e.code, e.message);
    throw e;
  }
});

/** Tells members' clients the session changed (the org feed). Best effort: a lost invalidation only delays a refetch. */
async function publish(env: RuntimeEnv, s: SessionRow) {
  try {
    await realtimeFromEnv(env)?.publishFeed(s.org_id, { t: "dork", dorkId: s.id });
  } catch (e) {
    console.error("bridge: feed publish failed", e instanceof Error ? e.message : e);
  }
}

/** Org secrets that are the runtime's own, never handed to the agent's environment (Codex's saved sign-in holds its refresh token). */
const NOT_AGENT_ENV = new Set([
  "BOAT_API_KEY",
  "BOAT_OAUTH",
  "BOAT_ORG",
  "BOAT_SNAPSHOT",
  "NAMESPACE_TOKEN",
  "NAMESPACE_REGION",
  "RUNCLOUD_API_KEY",
  "GITHUB_TOKEN",
  CODEX_AUTH,
  DEVIN_CREDENTIALS,
  ANTIGRAVITY_TOKEN,
]);
/** The org's agent sign-ins, which a local session (on its starter's Mac, with their own logins) never gets. */
const AGENT_LOGINS = new Set<string>(["CLAUDE_CODE_OAUTH_TOKEN", ...ANTIGRAVITY_SECRETS]);
/** States in which a bridge may be configured: its box exists and is (coming) up. */
const CONFIGURABLE = new Set(["creating", "waking", "working", "idle"]);

/** {op, args} -> {result}: the bridge's request/response ops. Secrets exist only in these responses: never in s2, never in a command. */
bridgeRoutes.post("/v1/bridge/:id/rpc", bridgeAuth, async (c) => {
  const env = renv(c);
  const s = c.get("session");
  const op = json<{ op?: unknown }>(c)?.op;
  if (op === "configure") {
    if (!CONFIGURABLE.has(s.state) || s.archived) return c.json({ result: null });
    const row = await env.DB.prepare(
      "select provider, mode, repo, branch, model, effort, fast, code_mode, agent_session_id, build_id, name_from, location, account_user_id, created_by, parent_id, instructions, handoff from runtime_sessions where id = ?",
    )
      .bind(s.id)
      .first<{
        instructions: string | null;
        handoff: string | null;
        provider: string;
        mode: string;
        repo: string | null;
        branch: string | null;
        model: string | null;
        effort: string | null;
        fast: number | null;
        code_mode: number | null;
        agent_session_id: string | null;
        name_from: string | null;
        build_id: string | null;
        location: string | null;
        account_user_id: string | null;
        created_by: string | null;
        parent_id: string | null;
      }>();
    const provider = row?.provider ?? "claude";
    // A local session (src/runtime/macBox.ts) runs on its starter's Mac: the agent uses the CLI login there, never the org's.
    const local = row?.location === "local";
    // The agent's sign-in, from the member's own the session runs for or the team's subscription (src/runtime/agentAccounts.ts):
    // Claude's token, always the member's own (src/runtime/claudeSignIn.ts: missing, the thread asks for it with a card); for
    // Antigravity a person's Google sign-in (agy's token file, only ever to that person's Antigravity sessions) or
    // the org's Gemini API key (handlemotion/dorks infra/bridge/src/antigravity.ts); Codex a current access token from a ChatGPT
    // sign-in (src/runtime/codex.ts), never its refresh token; Devin a person's CLI login.
    const account = row?.account_user_id ?? null;
    const from = (agent: Agent) => credentialOrg(env, s.org_id, account, agent);
    const orgClaude = !local || provider === "claude" ? await memberClaudeToken(env, s.org_id, (row && sessionMember(row)) ?? (await automationRunner(env, s.id))) : undefined;
    const claude = local ? undefined : orgClaude;
    const devinOrg = !local && provider === "devin" ? await from("devin") : null;
    const devin = devinOrg ? await devinCredentials(env, devinOrg) : undefined;
    const agyOrg = !local && provider === "antigravity" ? await from("antigravity") : null;
    let codex: Awaited<ReturnType<typeof codexAuth>> = null;
    if (local) {
      // nothing to check: Claude falls back to the org's token when its CLI is signed out on the Mac (claudeFallbackToken below);
      // another CLI that is signed out there says so in the chat
    } else if (provider === "devin") {
      if (!devin) return fail(412, "onboarding_incomplete", "Connect Devin in Settings › Connections.");
    } else if (provider === "antigravity") {
      if (!agyOrg || !(await antigravityReady(env, agyOrg)))
        return fail(412, "onboarding_incomplete", "Antigravity is not connected: sign in with Google in Settings › Connections, or save a Gemini API key (GEMINI_API_KEY)");
    } else if (provider === "codex") {
      // Hosted Codex is off (src/runtime/codex.ts hostedCodexOn): the thread says why, and the agent does not start.
      if (!hostedCodexOn(env)) {
        await sessionCard(env, s.id, [{ type: "error", message: CODEX_OFF }], "codex-off");
        return c.json({ result: null });
      }
      const codexOrg = await from("codex");
      try {
        codex = codexOrg ? await codexAuth(env, codexOrg) : null;
      } catch (e) {
        if (e instanceof CodexError) return fail(e.status, e.code, e.message);
        throw e;
      }
      if (!codex)
        return fail(
          412,
          "onboarding_incomplete",
          codexOrg === s.org_id ? "The team has not connected Codex (sign in with ChatGPT in Settings)" : "Connect your own Codex in Settings › Connections, or use the team's",
        );
    } else if (!claude) {
      // The bridge retries configure: it starts once the member answers the card (claudeSignIn.ts configureAgain asks at once).
      await askForClaude(env, s);
      return fail(412, "onboarding_incomplete", "Connect your own Claude Code: the card in this chat asks for it");
    }
    // Everything below reads independently (D1, decryption, GitHub): asked at once, since a new box's agent waits on this answer.
    // Merged in the order of precedence: org secrets, then the build's variables, then the session's branch and traces.
    const orgSecrets = async () => {
      // The team's Claude token only as chosen above: a member on their own subscription does not get the team's.
      const names = (await secretNames(env, s.org_id))
        .map(({ name }) => name)
        .filter((name) => !NOT_AGENT_ENV.has(name) && name !== "CLAUDE_CODE_OAUTH_TOKEN" && name !== ANTIGRAVITY_TOKEN && !(local && AGENT_LOGINS.has(name)));
      return Promise.all(names.map(async (name) => [name, await getSecret(env, s.org_id, name)] as const));
    };
    // The session's build (docs/builds.md): its variables over the org's (the Claude token still wins), and its services.
    const buildAndVars = async () => {
      const build = row?.build_id ? await getBuild(env, s.org_id, row.build_id) : undefined;
      return { build, vars: build ? await buildVarValues(env, s.org_id, build.id) : {} };
    };
    const [agy, secrets, { build, vars }, branch, traces, mcpServers, role, skills, github] = await Promise.all([
      // A Google sign-in reaches only agy, and only its owner's own Antigravity sessions: no other agent's environment.
      agyOrg ? antigravityToken(env, agyOrg) : undefined,
      orgSecrets(),
      buildAndVars(),
      // Prod-like testing (src/prodlike): the session's own database branch under the data source's variable (DATABASE_URL), over any
      // org or build value of that name. Never the data source's credential: only this branch's URL.
      branchEnv(env, s.org_id, s.id),
      // Prod-like traces (src/prodlike/traces.ts): the box reports to Dorks' Sentry project under its own environment. Nothing to set up.
      local ? {} : tracesEnv(env, s.org_id, s.id).catch((e) => (console.error("bridge: no traces env", e instanceof Error ? e.message : e), {})),
      mcpServerConfigs(env, s.org_id),
      local ? null : crewRoleOfSession(env, { mode: row?.mode, parent_id: row?.parent_id }),
      // The org's skills (Customize, src/runtime/skills.ts) by name and digest; the bridge fetches the files it lacks with the skills op.
      skillRefs(env, s.org_id),
      sessionGithub(env, { ...s, repo: row?.repo ?? null }, { configure: true }).catch((e: unknown) => {
        if (e instanceof GithubAppError) return e;
        if (e instanceof GithubOpError) return { token: "" } as Awaited<ReturnType<typeof sessionGithub>>;
        throw e;
      }),
    ]);
    if (github instanceof GithubAppError) return fail(412, "onboarding_incomplete", github.message);
    // The agent's environment: the Claude token plus the org's other secrets (CLI tokens and the like), never the runtime's own.
    const agentEnv: Record<string, string> = claude ? { CLAUDE_CODE_OAUTH_TOKEN: claude } : {};
    if (agy) agentEnv[ANTIGRAVITY_TOKEN] = agy;
    for (const [name, value] of secrets) if (value !== undefined) agentEnv[name] = value;
    for (const [name, value] of Object.entries(vars)) if (name !== "CLAUDE_CODE_OAUTH_TOKEN" && name !== DEVIN_CREDENTIALS) agentEnv[name] = value;
    Object.assign(agentEnv, branch, traces);
    const verificationSetup = build?.repos.find((item) => item.repo.toLowerCase() === row?.repo?.toLowerCase())?.setupScript;
    const crew: { role?: "coordinator" | "worker"; threads?: true } = local ? {} : role ? { role } : { threads: true };
    // A coordinator picks its workers' models from its member's roster (src/runtime/roster.ts): the guide, only what they can run now.
    const roster = role === "coordinator" && row ? await rosterGuide(env, s.org_id, sessionMember(row)).catch(() => "") : "";
    const resize = await resizeConfigOf(env, s);
    return c.json({
      result: {
        t: "configure",
        provider,
        mode: row?.mode ?? "chat",
        // A dork the user texts (a nerd) answers as itself: its name is its title (packages/shared dorkVoice.ts), unless that is still the first message standing in until a name is generated (name_from).
        ...(role === "coordinator" && s.title && !row?.name_from ? { name: s.title } : {}),
        // The owner's standing instructions for this dork (self_update, src/runtime/selfConfig.ts): the last part of its guidance.
        ...(row?.instructions ? { instructions: row.instructions } : {}),
        // The member's model roster (docs/roster.md), for a coordinator's dork_create picks: a part of its guidance.
        ...(roster ? { roster: roster.slice(0, 16_000) } : {}),
        // @dorks/shared configure: the repository to clone and the session's own branch in it, or null (a chat session)
        repo: row?.repo ? { fullName: row.repo, branch: row.branch || `agent/${s.id.slice(0, 8)}` } : null,
        // Codex's pair (absent: Codex's default), as the Mac sends it (services/bridge.ts modelFields); the others' model and effort.
        ...(provider === "codex"
          ? row?.model
            ? { codexModel: { model: row.model, effort: row.effort || "high" } }
            : {}
          : {
              // A Claude session stored without a model (one started before Opus was the default) runs on Opus too.
              ...(row?.model ? { model: row.model } : provider === "claude" ? { model: DEFAULT_CLAUDE_MODEL } : {}),
              ...(row?.effort ? { effort: row.effort } : {}),
              ...(provider === "claude" && row?.fast ? { fast: true } : {}),
              // Claude Code's experimental Code Mode, as the org had it when the session started (apps/server services/bridge.ts).
              ...(provider === "claude" && row?.code_mode ? { codeMode: true } : {}),
            }),
        env: { ...agentEnv, ...github.commitEnv },
        ...(codex ? { codexAuth: codex } : {}),
        // A local Claude session uses the Mac's own CLI login, and this org token only when that CLI is signed out.
        ...(local && provider === "claude" && orgClaude ? { claudeFallbackToken: orgClaude } : {}),
        ...(devin ? { devinCredentials: devin } : {}),
        // The org's MCP servers (Customize, src/runtime/mcp.ts), values opened; absent when there are none.
        ...(mcpServers.length ? { mcpServers } : {}),
        ...(skills.length ? { skills } : {}),
        ...(build?.services.length ? { services: build.services } : {}),
        // The build's Verification (src/prodlike/previewEnvSpec.ts): the defaults for candidate startup.
        ...(build?.previewEnv ? { previewEnv: build.previewEnv } : {}),
        ...(verificationSetup ? { verificationSetup } : {}),
        ghToken: github.token,
        resumeSessionId: row?.agent_session_id ?? null,
        // Moved here from another runtime (src/runtime/agentSwitch.ts): what its fresh session is briefed with. The bridge uses it only
        // when it starts a new session, never on a resume.
        ...(row?.handoff ? { handoff: row.handoff } : {}),
        // The session is mid-turn with no message on its way: a bridge that starts now was restarted under that turn, and carries it
        // on (infra/bridge turn-recovery.ts). After a pause or a Stop the state has moved on, and the turn is not brought back.
        working: s.state === "working" && !s.queued,
        // Grow on demand (src/runtime/resize.ts): whether this box may ask for a bigger machine, and between which sizes.
        ...(resize ? { resize } : {}),
        // Still titled after its first message: the bridge asks a small model for a short name and sends it back as `title`.
        ...(row?.name_from ? { nameFrom: row.name_from } : {}),
        // Its crew role (src/runtime/crew.ts): a nerd is a coordinator, a nerd's child its worker; each gets that role's guidance
        // and dork_* tools. Any other cloud session is a thread: its dorks MCP server lists the tools for the threads on its build.
        ...crew,
      },
    });
  }
  if (op === "heartbeat") return c.json({ result: {} });
  const args = (json<{ args?: unknown }>(c)?.args ?? {}) as Record<string, unknown>;
  try {
    if (op === "input") return c.json({ result: await inputOp(env, s, args) });
    // The agent's vault_* tools (src/runtime/vault.ts): list without asking; use, save and delete through an Allow / Deny card.
    if (op === "vault") return c.json({ result: await vaultOp(env, s, args) });
    // The agent's local_run / local_read: the session starter's own computer, through its relay (src/runtime/local.ts).
    if (op === "local") return c.json({ result: await localOp(env, s, args) });
    if (op === "gh_token") {
      if (!CONFIGURABLE.has(s.state) || s.archived) return c.json({ result: null });
      return c.json({ result: { token: (await sessionGithub(env, s, { authorEmail: args.authorEmail })).token } });
    }
    // The session's PR subscriptions (SubscriptionView[]): the bridge reads them when it connects and after each change it makes.
    if (op === "subscriptions") return c.json({ result: (await sessionSubscriptions(env, s.id)).map(subscriptionView) });
    if (op === "subscribe_pr") return c.json({ result: await subscribePr(env, s, args) });
    if (op === "unsubscribe_pr") return c.json({ result: await unsubscribePr(env, s, args) });
    // The agent's run_wait (src/runtime/runWaits.ts): it sleeps until a GitHub Actions run ends.
    if (op === "run_wait") return c.json({ result: await runWaitOp(env, s, args) });
    // The agent's wait_for / wait_list / wait_cancel (src/runtime/waits.ts): durable waits that let the box sleep.
    if (op === "wait") return c.json({ result: await waitOp(env, s, args) });
    if (op === "comment") return c.json({ result: await commentOp(env, s, args) });
    // The agent's machine_* tools (src/runtime/buildAgent.ts): its own session's build only.
    if (op === "build") return c.json({ result: await buildOp(env, s, args) });
    // A current access token for one of the org's OAuth MCP servers, for the bridge's proxy (src/runtime/mcpOAuth.ts); the
    // refresh token stays here. A refusal's message says to sign in again, which the proxy shows the agent.
    if (op === "mcp_token") return c.json({ result: await mcpAccessToken(env, s.org_id, args.name, args.stale) });
    // A fresh ChatGPT access token for a Codex session whose token was refused (handlemotion/dorks services/bridge.ts codexToken).
    if (op === "codex_token") return c.json({ result: await codexTokenOp(env, s) });
    // Telemetry and verification are scoped to this session.
    if (op === "telemetry") return c.json({ result: await telemetryOp(env, s, args) });
    if (op === "resize") return c.json({ result: await requestResize(env, s, args) });
    if (op === "candidate_verification") return c.json({ result: await candidateVerificationOp(env, s, args) });
    // Chat images (src/runtime/chatImages.ts): an attachment of this session for the agent's turn, and the agent's screenshot_share.
    if (op === "get_image") return c.json({ result: await getImage(env, s.org_id, s.id, args.id) });
    if (op === "share_image") return c.json({ result: await shareImage(env, s.org_id, s.id, args.data, args.caption) });
    // The agent's link_share (src/runtime/linkCards.ts): the link's card, read (or found) now so the chat shows it at once.
    if (op === "share_link")
      return c.json({
        result: await linkCard(env, s.org_id, typeof args.url === "string" ? args.url : "", {
          keep: (bytes) => keepImage(env, s.org_id, s.id, bytes),
          keepIcon: (src, bytes) => keepIcon(env, s.org_id, src, bytes),
        }),
      });
    // The agent's preview_show: Boat hosts the port (src/runtime/previews.ts); the dork view lists it under `previews`.
    if (op === "show_preview") return c.json({ result: await showPreview(env, s, args) });
    if (op === "hide_previews") return c.json({ result: await hidePreviews(env, s, args) });
    // One of the org's skills, for a bridge that lacks it (configure lists them by digest).
    if (op === "skill") return c.json({ result: await skillBundle(env, s.org_id, args.name) });
    // Many of them in one round trip (a new box lacks them all); `rest`: the ones to ask for again.
    if (op === "skills") return c.json({ result: await skillBundles(env, s.org_id, args.names) });
    // The agent's ship_verify (src/runtime/ships.ts).
    if (op === "ship") return c.json({ result: await shipOp(env, s, args) });
    // The agent's debug_inspect, debug_logs and debug_transcript (src/runtime/debugging.ts): this session, or one a debug ID names.
    if (op === "debug") return c.json({ result: await debugOp(env, s, args) });
    // The agent's feedback_send (src/runtime/feedback.ts): an issue in the Dorks repository, filed as the Dorks GitHub App.
    if (op === "feedback") return c.json({ result: await feedbackOp(env, s, args) });
    // The agent's simulator_* tools (src/runtime/simulators.ts): a Linux worker's leased iOS simulator.
    if (op === "simulator") return c.json({ result: await simulatorOp(env, s, args) });
    // The agent's dork_* tools (src/runtime/crew.ts): the other threads on its build.
    if (op === "crew") return c.json({ result: await crewOp(env, s, args) });
    // The agent's job_* tools (src/automations/jobTools.ts): its own standing jobs, the automations that wake it.
    if (op === "job") return c.json({ result: await jobOp(env, s, args) });
    // The merge card is gone, but a box started from an older bridge still has its pr_merge_request tool: tell that agent what to do instead.
    if (op === "merge") return fail(409, "conflict", "Dorks has no merge card any more. Tell the user it is ready to merge, with its link: they merge it from the pull request panel.");
    // The agent's self_* tools (src/runtime/selfConfig.ts): its own name, face, model and instructions, and the team's skills and MCP
    // servers behind an approval card.
    if (op === "self") return c.json({ result: await selfOp(env, s, args) });
  } catch (e) {
    if (e instanceof CodexError) return fail(e.status, e.code, e.message);
    if (e instanceof BuildError) return fail(e.status, e.code, e.message);
    if (e instanceof OAuthError) return fail({ not_found: 404, invalid: 400, failed: 502, not_configured: 409 }[e.code], e.code, e.message);
    if (e instanceof InputError || e instanceof LocalError || e instanceof VaultError) return fail(e.status, e.code, e.message);
    if (e instanceof GithubOpError) return fail(409, "conflict", e.message);
    if (e instanceof GithubAppError) return fail(412, "onboarding_incomplete", e.message);
    if (e instanceof CommentError) return fail(e.status, e.code, e.message);
    if (e instanceof TelemetryError || e instanceof GateError) return fail(e.status, e.code, e.message);
    if (e instanceof ImageError || e instanceof LinkError) return fail(e.status, e.code, e.message);
    if (e instanceof PrError || e instanceof SelfConfigError) return fail(e.status, e.code, e.message);
    if (e instanceof AutomationError) return fail(e.status, e.code, e.message);
    if (e instanceof SimulatorError) return fail(e.status, e.code, e.message);
    if (e instanceof PreviewError || e instanceof SkillError || e instanceof ShipError || e instanceof DebugError || e instanceof FeedbackError || e instanceof CrewError || e instanceof WaitError)
      return fail(e.status, e.code, e.message);
    throw e;
  }
  return fail(400, "invalid", `unknown op ${String(op)}`);
});

/** `codex_token`: only a Codex session's bridge, while it may be configured; refreshed unless another box just did. */
async function codexTokenOp(env: RuntimeEnv, s: SessionRow) {
  const row = await env.DB.prepare("select provider, account_user_id from runtime_sessions where id = ?").bind(s.id).first<{ provider: string; account_user_id: string | null }>();
  if (row?.provider !== "codex") throw new CodexError(403, "forbidden", "Not a Codex worker");
  if (!hostedCodexOn(env)) throw new CodexError(403, "forbidden", CODEX_OFF);
  if (!CONFIGURABLE.has(s.state) || s.archived) throw new CodexError(409, "sleeping", "This worker is asleep");
  const from = await credentialOrg(env, s.org_id, row.account_user_id, "codex");
  const auth = from ? await codexAuth(env, from, { force: true }) : null;
  if (!auth) throw new CodexError(409, "not_configured", "The team has not connected Codex (sign in with ChatGPT in Settings)");
  return auth;
}
