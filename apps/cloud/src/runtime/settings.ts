// apps/server's /api/settings for a cloud org (docs/org-runtime.md, phase 10): what the app reads on every start (its onboarding
// checklist, the new-session menu) and the agent/Boat credentials an owner or admin saves. A cloud org has no local settings: each
// field comes from the org's secrets, plan, GitHub App installations or builds; settings that only make sense for one computer
// (local access, the Boat CLI, a Boat environment for Codex) are answered as off and ignored on save. Antigravity's Google sign-in
// and Codex's ChatGPT sign-in run in a Boat sandbox (src/runtime/antigravity.ts, src/runtime/codex.ts): POST /api/antigravity/sign-in
// and /sign-in/finish, POST /api/codex/sign-in, /sign-in/finish and DELETE /api/codex/sign-in. In a team, each of these routes takes
// ?account=personal to act on the reader's own subscriptions (their personal workspace's), and PUT /api/agent-accounts picks which
// subscription the reader's sessions use for Claude Code and Codex (src/runtime/agentAccounts.ts).
import { Hono, type Context } from "hono";
import { createMiddleware } from "hono/factory";
import { KNOWN_CLAUDE_MODELS } from "@dorks/shared/claudeModels";
import { session, type AppEnv } from "../session";
import { can, workspaceRole } from "../teams";
import { fail } from "../util";
import { personalOwner } from "../github/member";
import { cancelDevinSignIn, DevinSignInError, finishDevinSignIn, startDevinSignIn } from "./devinSignIn";
import { DEVIN_CREDENTIALS } from "./devin";
import { defaultBuildId } from "./builds";
import { dorksBaseLabel, teamBase } from "./baseSnapshot";
import type { RuntimeEnv } from "./env";
import { piBrainOn } from "./brainRef";
import { claudeCodeMode, sleepMs } from "./lifecycle";
import { deleteSecret, getSecret, MAX_SECRET_BYTES, secretNames, SecretsUnavailable, setSecret } from "./secrets";
import { publishSettings } from "../realtime/index.ts";
import { AntigravityError, ANTIGRAVITY_TOKEN, antigravityModels, cancelSignIn, finishSignIn, GEMINI_API_KEY, signInView, signOut, startSignIn } from "./antigravity";
import * as codex from "./codex";
import { waitUntil } from "cloudflare:workers";
import { authorizeUrl, BOAT_OAUTH, boatAuthStatus, BoatAuthError, CALLBACK_PATH, connectWithCode, disconnectBoat, oauthConfigured, safeReturnTo, takeState, type BoatAuthEnv } from "./boatAuth";
import { retryAfterBoatReconnect } from "./boatNotice";
import { connectedMac } from "./local";
import { ConnectError, connectStatus, isConnectProvider, startConnect } from "./connect";
import { hostedOn, RUNCLOUD_API_KEY, NAMESPACE_REGION, NAMESPACE_TOKEN, type RuntimesEnv } from "./runtimes";
import { runcloudClient, RunCloudError } from "@dorks/core/runcloud";
import { describeNamespaceFailure, namespaceClient, NamespaceError, nscTokenCreateCommand, parseNamespaceToken } from "@dorks/core/namespace";
import { isSharedAgent, namesOf, ownWorkspace, setSource, sourcesFor } from "./agentAccounts";
import { dictationSettings } from "./dictation";

type SEnv = AppEnv & { Variables: { role: string; target: string } };
export const settingsApi = new Hono<SEnv>();
const renv = (c: Context<SEnv>) => c.env as RuntimeEnv;
/** The org a route acts on: the workspace in the path, or with ?account=personal the reader's personal workspace. */
const org = (c: Context<SEnv>) => c.get("target") ?? c.req.param("orgId")!;

const member = createMiddleware<SEnv>(async (c, next) => {
  const workspace = c.req.param("orgId")!;
  const role = await workspaceRole(c.env, workspace, c.get("userId"));
  if (!role) return fail(404, "not_found", "No such team");
  // ?account=personal: the reader's own subscriptions, which are their personal workspace's connections (src/runtime/agentAccounts.ts),
  // so a team's Settings › Connections signs them in and out with the same routes, as the owner of that workspace. A sign-in's sandbox
  // still runs on the Boat of the workspace in the path (the team's: a personal workspace may have none).
  if (c.req.query("account") === "personal") {
    const own = await ownWorkspace(renv(c), c.get("userId"));
    const ownRole = own ? await workspaceRole(c.env, own, c.get("userId")) : null;
    if (!own || !ownRole) return fail(404, "not_found", "You have no personal workspace");
    c.set("target", own);
    c.set("role", ownRole);
  } else {
    c.set("target", workspace);
    c.set("role", role);
  }
  await next();
});

/** Tells clients to refetch settings: the org changed and, for the reader's own subscriptions, the workspace they changed them from. */
const publish = async (c: Context<SEnv>) => {
  await publishSettings(renv(c), org(c));
  if (org(c) !== c.req.param("orgId")) await publishSettings(renv(c), c.req.param("orgId")!);
};

/** One org's agent sign-ins as Settings shows them; `personal`: a personal workspace, the only place a person's own sign-ins live. */
async function agentConnections(env: RuntimeEnv, orgId: string, has: Set<string>, personal: boolean) {
  const hasCodex = has.has(codex.CODEX_AUTH);
  // Hosted Codex off (codex.ts hostedCodexOn): no sign-in, account or models, so the pickers and Settings leave Codex out.
  const hosted = codex.hostedCodexOn(env);
  const [agySignIn, agyModels, codexSignIn, codexAccount, codexModels] = await Promise.all([
    personal ? signInView(env, orgId, has.has(ANTIGRAVITY_TOKEN)) : null,
    antigravityModels(env, orgId),
    hosted ? codex.signInView(env, orgId, hasCodex) : null,
    hosted ? codex.codexAccount(env, orgId, hasCodex) : null,
    hosted ? codex.codexModels(env, orgId) : [],
  ]);
  return {
    claudeToken: has.has("CLAUDE_CODE_OAUTH_TOKEN"),
    devinReady: personal && has.has(DEVIN_CREDENTIALS),
    // Antigravity: a person's Google sign-in (agy's token file), or a Gemini API key, as org secrets.
    antigravityToken: personal && has.has(ANTIGRAVITY_TOKEN),
    antigravityReady: has.has(GEMINI_API_KEY) || (personal && has.has(ANTIGRAVITY_TOKEN)),
    antigravitySignIn: agySignIn,
    antigravityModels: agyModels,
    // Codex: a ChatGPT sign-in (Codex's auth.json, an org secret), the sign-in to offer, and the plan's models.
    codexHosted: hosted,
    // A Claude Code worker starts without a token: it asks its member for their own in its thread (claudeSignIn.ts).
    claudeInThread: true,
    codexAccount,
    codexSignIn,
    codexModels,
  };
}

/**
 * A team's agents as `userId` sees them (src/runtime/agentAccounts.ts): the top-level fields are what the reader's sessions use (the
 * new-session menu reads them), `accounts` the team's shared Codex, the reader's own (their personal workspace's) and the pick.
 */
async function teamAgents(env: RuntimeEnv, orgId: string, userId: string, has: Set<string>, team: Awaited<ReturnType<typeof agentConnections>>) {
  const ownId = await ownWorkspace(env, userId);
  const ownHas = await namesOf(env, ownId);
  const own = await agentConnections(env, ownId ?? orgId, ownId ? ownHas : new Set(), !!ownId);
  const use = await sourcesFor(env, orgId, userId, { team: has, own: ownHas });
  const codexFrom = use.codex === "personal" ? own : team;
  return {
    // Claude Code is always the reader's own (agentAccounts.ts): a team holds no Claude token.
    claudeToken: own.claudeToken,
    codexHosted: team.codexHosted,
    claudeInThread: team.claudeInThread,
    codexAccount: codexFrom.codexAccount,
    codexSignIn: codexFrom.codexSignIn,
    codexModels: codexFrom.codexModels,
    // Devin and a Google sign-in for Antigravity are always the reader's own; a team's Gemini API key serves anyone without one.
    devinAvailable: true,
    devinReady: own.devinReady,
    antigravityToken: own.antigravityToken,
    antigravityReady: has.has(GEMINI_API_KEY) || own.antigravityToken,
    antigravitySignIn: own.antigravitySignIn,
    antigravityModels: own.antigravityToken ? own.antigravityModels : team.antigravityModels,
    accounts: {
      team: { codexAccount: team.codexAccount, codexSignIn: team.codexSignIn },
      own: {
        claudeToken: own.claudeToken,
        codexAccount: own.codexAccount,
        codexSignIn: own.codexSignIn,
        antigravityToken: own.antigravityToken,
        antigravitySignIn: own.antigravitySignIn,
        devinReady: own.devinReady,
      },
      use,
    },
  };
}

/** The Settings view (packages/client types.ts) of a cloud org, as `userId` reads it (a team's agents depend on the reader). */
export async function cloudSettings(env: RuntimeEnv, orgId: string, userId?: string) {
  const [names, gh, defaultBuild, base, codeMode, personal, dictation, boatStatus] = await Promise.all([
    secretNames(env, orgId).catch((e) => (e instanceof SecretsUnavailable ? [] : Promise.reject(e))),
    env.DB.prepare("select account_login from github_installations where org_id = ? and suspended_at is null order by created_at limit 1").bind(orgId).first<{ account_login: string }>(),
    defaultBuildId(env, orgId),
    teamBase(env, orgId, { tolerant: true }),
    claudeCodeMode(env, orgId),
    personalOwner(env, orgId),
    // Dictation (src/runtime/dictation.ts): whether the reader saved their own key (never the key) and what a recording runs on.
    userId ? dictationSettings(env, orgId, userId) : undefined,
    // Boat's sign-in: the last refresh that failed and, once Boat refused the grant, why and when (src/runtime/boatAuth.ts).
    boatAuthStatus(env as BoatAuthEnv, orgId),
  ]);
  const has = new Set(names.map((n) => n.name));
  const boatConnected = has.has(BOAT_OAUTH) || has.has("BOAT_API_KEY");
  const mine = await agentConnections(env, orgId, has, !!personal);
  const agents = personal || !userId ? { ...mine, devinAvailable: !!personal } : await teamAgents(env, orgId, userId, has, mine);
  return {
    ...agents,
    // Every cloud workspace connects its own Boat (Boat's sign-in, or a pasted key).
    boatKey: boatConnected,
    boatSignIn: boatSignInView(env, boatConnected),
    // Mac workers (src/runtime/macRuntime.ts) and Linux workers' simulators (src/runtime/simulators.ts): the workspace's own Namespace
    // and Run Cloud accounts (Settings › Connections), or Dorks' where a hosted plan turns them on.
    ...runtimeConnections(env, orgId, has),
    // Settings › Boat: Sign in with Boat (Connect / Disconnect), with a pasted key as the fallback below it.
    boatOAuth: { available: oauthConfigured(env), connected: has.has(BOAT_OAUTH), keySaved: has.has("BOAT_API_KEY"), ...boatStatus },
    github: gh ? { configured: true, login: gh.account_login } : { configured: false, login: null },
    boatOrg: null,
    boatEnvironment: null,
    // What sessions start from (the app's checklist "Prepare Boat" and canCreate read it): Dorks' published base snapshot as soon as Boat
    // is connected (src/runtime/baseSnapshot.ts), or the team's own. Never the share code itself.
    baseSnapshotId: base && (boatConnected || !base.managed) ? base.label : null,
    sleepMinutes: Math.round(sleepMs(env) / 60_000),
    commentPolicy: { mode: "all" as const },
    claudeCodeMode: codeMode,
    // Pi dorks (src/runtime/brain.ts) can start in this org: PI_BRAIN names it, or every org.
    piAvailable: piBrainOn(env, orgId),
    ...(dictation ? { dictation } : {}),
    localAlwaysAllow: false,
    boxProvider: "boat",
    // The picker's Claude names and versions: from here, so an installed Mac app shows a new model as soon as the Worker deploys.
    claudeModels: KNOWN_CLAUDE_MODELS,
    defaultBuildId: defaultBuild,
    sentry: { connected: false, org: null, url: null },
  };
}

/** Settings' view of Mac workers and simulators: whether a key is saved, and whether new workers can use them (and who pays). */
function runtimeConnections(env: RuntimesEnv, orgId: string, has: Set<string>) {
  const hosted = hostedOn(env, orgId);
  const mac = has.has(NAMESPACE_TOKEN) ? ("byo" as const) : hosted.mac ? ("dorks-hosted" as const) : null;
  const simulator = has.has(RUNCLOUD_API_KEY) ? ("byo" as const) : hosted.simulator ? ("dorks-hosted" as const) : null;
  return {
    namespaceKey: has.has(NAMESPACE_TOKEN),
    runcloudKey: has.has(RUNCLOUD_API_KEY),
    mac: mac ? { available: true, billing: mac } : { available: false, billing: null, reason: "Connect Namespace in Settings › Connections to run Mac workers." },
    simulators: simulator
      ? { available: true, billing: simulator }
      : { available: false, billing: null, reason: "Connect Run Cloud in Settings › Connections to give Linux workers an iOS simulator." },
  };
}

/** Asks Namespace or Run Cloud whether a key works (one cheap list call). A message when it is refused; null when it works. */
async function checkRuntimeKey(env: RuntimeEnv, k: "namespaceToken" | "runcloudKey", value: string, region: unknown): Promise<string | null> {
  // Local development and the e2e scripts save stand-in keys.
  if (env.DEV === "1") return null;
  try {
    if (k === "runcloudKey") await runcloudClient({ apiKey: value }).account();
    else await namespaceClient({ token: value, region: typeof region === "string" && region.trim() ? region.trim() : undefined }).listInstances({ "dorks-check": "1" });
    return null;
  } catch (e) {
    if (e instanceof RunCloudError && (e.status === 401 || e.status === 403)) return "Run Cloud refused this key. Create an API key in the run.cloud dashboard.";
    if (e instanceof NamespaceError) {
      // A malformed token is a 400 invalid_argument too ("invalid token format"): say token, not region.
      const f = describeNamespaceFailure(e);
      if (f.kind === "token" || f.kind === "grant") return `${f.reason} Make one with: ${nscTokenCreateCommand()}`;
      if (f.kind === "region" || e.code === "invalid_argument") return "That is not a Namespace region (us or eu).";
    }
    return `Could not check the key: ${e instanceof Error ? e.message : String(e)}`;
  }
}

/**
 * The checklist's Connect Boat row (apps/web SetupStatus): null once connected, or when this server has no Boat OAuth
 * app (the row then offers a key in Settings). Signed out until Boat's callback lands, so its Sign in button stays there for someone
 * who closed Boat's tab; pressing it again starts a fresh sign-in.
 */
function boatSignInView(env: BoatAuthEnv, connected: boolean) {
  if (connected || !oauthConfigured(env)) return null;
  return { state: "signed_out" as const };
}

/** SettingsPatch fields a cloud org stores, as the org secret each one is. "" clears it. */
const SECRET_OF: Record<string, string> = {
  claudeToken: "CLAUDE_CODE_OAUTH_TOKEN",
  devinCredentials: DEVIN_CREDENTIALS,
  // agy's token file (as the sign-in saved it, or pasted); "" signs Antigravity out.
  antigravityToken: ANTIGRAVITY_TOKEN,
  boatKey: "BOAT_API_KEY",
  boatOrg: "BOAT_ORG",
  namespaceToken: NAMESPACE_TOKEN,
  namespaceRegion: NAMESPACE_REGION,
  runcloudKey: RUNCLOUD_API_KEY,
  baseSnapshotId: "BOAT_SNAPSHOT",
};

const P = "/v1/orgs/:orgId/api/settings";
settingsApi.get(P, session, member, async (c) => {
  const [settings, macId] = await Promise.all([cloudSettings(renv(c), org(c), c.get("userId")), connectedMac(renv(c), c.get("userId"))]);
  // Local sessions (src/runtime/macBox.ts) run on the reader's own Mac, so whether they can start is the reader's, not the org's.
  return c.json({ ...settings, local: macId ? { available: true } : { available: false, reason: "Open the Dorks app on your Mac, signed in, to run workers there." } });
});
settingsApi.put(P, session, member, async (c) => {
  if (!can(c.get("role"), { server: ["manage"] })) return fail(403, "forbidden", "Only an owner or admin of this team can change its settings");
  const patch = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!patch || typeof patch !== "object") return fail(400, "invalid", "a JSON body is required");
  if (patch.claudeCodeMode !== undefined && typeof patch.claudeCodeMode !== "boolean") return fail(400, "invalid", "claudeCodeMode must be true or false");
  if (patch.devinCredentials !== undefined && (await personalOwner(renv(c), org(c))) !== c.get("userId")) return fail(403, "forbidden", "Connect Devin in your personal workspace.");
  // A Google sign-in is one person's: saved only in its owner's personal workspace ("" still signs any workspace out).
  if (typeof patch.antigravityToken === "string" && patch.antigravityToken !== "" && (await personalOwner(renv(c), org(c))) !== c.get("userId"))
    return fail(403, "forbidden", "Sign in to Antigravity from your personal workspace.");
  // Claude Code is each member's own (agentAccounts.ts): a team holds no Claude token ("" still clears an old one).
  if (typeof patch.claudeToken === "string" && patch.claudeToken !== "" && !(await personalOwner(renv(c), org(c))))
    return fail(403, "forbidden", "Connect Claude Code in your personal workspace: each member signs in with their own.");
  const writes = Object.entries(patch).filter(([k]) => k in SECRET_OF);
  for (const [k, v] of writes) {
    if (typeof v !== "string" || new TextEncoder().encode(v).length > MAX_SECRET_BYTES) return fail(400, "invalid", `${k} must be a string`);
  }
  // What nsc prints is not the bare token: `--output token` and `--token_file` write {"bearer_token": "..."}. The token inside is saved.
  for (const w of writes) {
    if (w[0] !== "namespaceToken" || !(w[1] as string).trim()) continue;
    const token = parseNamespaceToken(w[1] as string);
    if (!token) return fail(400, "invalid", "That is not a Namespace token. Paste the token (it starts with nsrt_), or everything nsc token create printed.");
    w[1] = token;
  }
  // A Namespace token or Run Cloud key is tried before it is saved, so a typo is caught here rather than when a worker starts. The
  // check is one list call: it cannot tell whether the token may run commands on a Mac ("exec"), which a worker's start says if not.
  for (const [k, v] of writes) {
    const refused = (k === "namespaceToken" || k === "runcloudKey") && (v as string).trim() ? await checkRuntimeKey(renv(c), k, (v as string).trim(), patch.namespaceRegion) : null;
    if (refused) return fail(400, "invalid", refused);
  }
  try {
    for (const [k, v] of writes) {
      const name = SECRET_OF[k]!;
      if (k === "devinCredentials") await cancelDevinSignIn(renv(c), org(c));
      if (k === "antigravityToken" && v === "") await signOut(renv(c), org(c));
      // Disconnect Boat: the sign-in goes with the key.
      else if (k === "boatKey" && v === "") {
        await disconnectBoat(renv(c), org(c));
        await deleteSecret(renv(c), org(c), name);
      }
      // Dorks' snapshot sent back as it was shown (Settings › Base snapshot's field starts with it): no override, Dorks' stays.
      else if (v === "" || (k === "baseSnapshotId" && (v as string).trim() === dorksBaseLabel(renv(c)))) await deleteSecret(renv(c), org(c), name);
      else {
        await setSecret(renv(c), org(c), name, (v as string).trim(), c.get("userId"));
        if (k === "antigravityToken") await cancelSignIn(renv(c), org(c));
      }
    }
  } catch (e) {
    if (e instanceof SecretsUnavailable) return fail(503, "not_configured", "Org secrets are not configured on this server");
    throw e;
  }
  // Code Mode is a plain preference: no plan needed, new Claude sessions read it when they start (lifecycle.ts startSession).
  if (typeof patch.claudeCodeMode === "boolean")
    await c.env.DB.prepare(
      "insert into org_runtime_settings (org_id, claude_code_mode, updated_at) values (?, ?, ?) on conflict (org_id) do update set claude_code_mode = excluded.claude_code_mode, updated_at = excluded.updated_at",
    )
      .bind(org(c), patch.claudeCodeMode ? 1 : 0, Date.now())
      .run();
  if (writes.length || typeof patch.claudeCodeMode === "boolean") await publish(c);
  return c.json({});
});

// ---- Connect flows (src/runtime/connect.ts, docs/connect.md): make a provider's credential on the reader's connected Mac and save it to
// this workspace's settings from there. Owners and admins, as the settings they change; the answer says where the flow is, never a credential.
const connectFail = (e: unknown) => {
  if (e instanceof ConnectError) return fail(e.status, e.code, e.message);
  throw e;
};
settingsApi.post("/v1/orgs/:orgId/api/connect/:provider", session, member, async (c) => {
  if (!can(c.get("role"), { server: ["manage"] })) return fail(403, "forbidden", "Only an owner or admin of this team can change its connections");
  const provider = c.req.param("provider");
  if (!isConnectProvider(provider)) return fail(400, "invalid", "provider must be namespace or runcloud");
  const body = (await c.req.json().catch(() => null)) as { region?: unknown } | null;
  try {
    return c.json(await startConnect(renv(c), c.get("userId"), org(c), provider, typeof body?.region === "string" ? body.region : undefined));
  } catch (e) {
    return connectFail(e);
  }
});
settingsApi.get("/v1/orgs/:orgId/api/connect/:id", session, member, async (c) => {
  try {
    return c.json(await connectStatus(renv(c), c.get("userId"), c.req.param("id")!));
  } catch (e) {
    return connectFail(e);
  }
});

// ---- The reader's Mac and simulator minutes this month, what they cost and what runs now (src/runtime/runtimes.ts).

// ---- Which subscription a team member's sessions use for Codex (src/runtime/agentAccounts.ts): each member's own pick, so any
// member may make it. {codex: "shared" | "personal"}. Claude Code is always the member's own.
settingsApi.put("/v1/orgs/:orgId/api/agent-accounts", session, member, async (c) => {
  const workspace = c.req.param("orgId")!;
  if (await personalOwner(renv(c), workspace)) return fail(400, "invalid", "A personal workspace uses its own connections");
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") return fail(400, "invalid", "a JSON body is required");
  const picks = Object.entries(body);
  for (const [agent, source] of picks) if (!isSharedAgent(agent) || (source !== "shared" && source !== "personal")) return fail(400, "invalid", "pick shared or personal for codex");
  for (const [agent, source] of picks) await setSource(renv(c), workspace, c.get("userId"), agent as "codex", source as "shared" | "personal");
  return c.json({});
});

// ---- Codex's ChatGPT sign-in (src/runtime/codex.ts): owners and admins of an org, as the settings they change. Antigravity's Google
// sign-in (src/runtime/antigravity.ts) is the personal workspace owner's own, which startSignIn and finishSignIn check.
const managerOf = (agent: string) =>
  createMiddleware<SEnv>(async (c, next) => {
    if (!can(c.get("role"), { server: ["manage"] })) return fail(403, "forbidden", `Only an owner or admin of this team can sign ${agent} in`);
    await next();
  });
const agyFail = (e: unknown) => {
  if (e instanceof AntigravityError) return fail(e.status, e.code, e.message);
  if (e instanceof SecretsUnavailable) return fail(503, "not_configured", "Org secrets are not configured on this server");
  throw e;
};
settingsApi.post("/v1/orgs/:orgId/api/antigravity/sign-in", session, member, async (c) => {
  try {
    const v = await startSignIn(renv(c), org(c), c.get("userId"), c.req.param("orgId")!);
    await publish(c);
    return c.json({ antigravitySignIn: v });
  } catch (e) {
    return agyFail(e);
  }
});
settingsApi.post("/v1/orgs/:orgId/api/antigravity/sign-in/finish", session, member, async (c) => {
  const body = (await c.req.json().catch(() => null)) as { url?: unknown } | null;
  try {
    const v = await finishSignIn(renv(c), org(c), c.get("userId"), body?.url);
    await publish(c);
    return c.json({ antigravitySignIn: v });
  } catch (e) {
    return agyFail(e);
  }
});

const devinSignIn = "/v1/orgs/:orgId/api/devin/sign-in";
const devinFail = (e: DevinSignInError) => fail(e.status, e.status === 400 ? "invalid" : e.status === 409 ? "conflict" : "failed", e.message);
settingsApi.post(devinSignIn, session, member, async (c) => {
  const env = renv(c);
  if ((await personalOwner(env, org(c))) !== c.get("userId")) return fail(403, "forbidden", "Connect Devin in your personal workspace.");
  try {
    return c.json({ url: await startDevinSignIn(env, org(c), c.req.param("orgId")!) });
  } catch (e) {
    if (e instanceof DevinSignInError) return devinFail(e);
    throw e;
  }
});
settingsApi.delete(devinSignIn, session, member, async (c) => {
  const env = renv(c);
  if ((await personalOwner(env, org(c))) !== c.get("userId")) return fail(403, "forbidden", "Connect Devin in your personal workspace.");
  await cancelDevinSignIn(env, org(c));
  return c.json({});
});
settingsApi.post(devinSignIn + "/finish", session, member, async (c) => {
  const env = renv(c);
  const user = c.get("userId");
  if ((await personalOwner(env, org(c))) !== user) return fail(403, "forbidden", "Connect Devin in your personal workspace.");
  const body = (await c.req.json().catch(() => null)) as { url?: unknown } | null;
  try {
    await finishDevinSignIn(env, org(c), user, body?.url);
    await publish(c);
    return c.json({});
  } catch (e) {
    if (e instanceof DevinSignInError) return devinFail(e);
    throw e;
  }
});

const codexManager = managerOf("Codex");
const codexHosted = createMiddleware<SEnv>(async (c, next) => {
  if (!codex.hostedCodexOn(renv(c))) return fail(403, "forbidden", codex.CODEX_OFF);
  await next();
});
const codexFail = (e: unknown) => {
  if (e instanceof codex.CodexError) return fail(e.status, e.code, e.message);
  if (e instanceof SecretsUnavailable) return fail(503, "not_configured", "Org secrets are not configured on this server");
  throw e;
};
settingsApi.post("/v1/orgs/:orgId/api/codex/sign-in", session, member, codexHosted, codexManager, async (c) => {
  try {
    const v = await codex.startSignIn(renv(c), org(c), c.get("userId"), c.req.param("orgId")!);
    await publish(c);
    return c.json({ codexSignIn: v });
  } catch (e) {
    return codexFail(e);
  }
});
settingsApi.post("/v1/orgs/:orgId/api/codex/sign-in/finish", session, member, codexHosted, codexManager, async (c) => {
  const body = (await c.req.json().catch(() => null)) as { url?: unknown } | null;
  try {
    const v = await codex.finishSignIn(renv(c), org(c), c.get("userId"), body?.url);
    await publish(c);
    return c.json({ codexSignIn: v });
  } catch (e) {
    return codexFail(e);
  }
});
// Sign out: an owner or admin, whatever the plan (a team that left a paid plan can still drop its sign-in).
settingsApi.delete("/v1/orgs/:orgId/api/codex/sign-in", session, member, async (c) => {
  if (!can(c.get("role"), { server: ["manage"] })) return fail(403, "forbidden", "Only an owner or admin of this team can sign Codex out");
  try {
    await codex.signOut(renv(c), org(c));
  } catch (e) {
    return codexFail(e);
  }
  await publish(c);
  return c.json({});
});

// ---- Connect Boat (src/runtime/boatAuth.ts): Boat's OAuth for a cloud workspace, owners and admins. The app's checklist calls
// POST /api/boat/sign-in and opens the link; the site's onboarding passes returnTo to come back to itself.
const boatManager = managerOf("Boat");
const boatFail = (e: unknown) => {
  if (e instanceof BoatAuthError) return fail(e.status, e.code, e.message);
  if (e instanceof SecretsUnavailable) return fail(503, "not_configured", "Org secrets are not configured on this server");
  throw e;
};
settingsApi.post("/v1/orgs/:orgId/api/boat/sign-in", session, member, boatManager, async (c) => {
  const body = (await c.req.json().catch(() => null)) as { returnTo?: unknown } | null;
  try {
    const { url, expiresAt } = await authorizeUrl(c.env as BoatAuthEnv, org(c), c.get("userId"), c.req.url, safeReturnTo(c.env as BoatAuthEnv, body?.returnTo));
    return c.json({ boatSignIn: { state: "signing_in", url, expiresAt: new Date(expiresAt).toISOString() } });
  } catch (e) {
    return boatFail(e);
  }
});
// Disconnect: an owner or admin, whatever the plan. Revokes Dorks' grant at Boat; a pasted key stays (PUT settings boatKey "" drops both).
settingsApi.delete("/v1/orgs/:orgId/api/boat/sign-in", session, member, async (c) => {
  if (!can(c.get("role"), { server: ["manage"] })) return fail(403, "forbidden", "Only an owner or admin of this team can disconnect Boat");
  try {
    await disconnectBoat(c.env as BoatAuthEnv, org(c));
  } catch (e) {
    return boatFail(e);
  }
  await publish(c);
  return c.json({});
});

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
const page = (status: number, title: string, text: string, link?: string) =>
  new Response(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc(title)}</title><body style="font:16px system-ui;max-width:32em;margin:4em auto;padding:0 1em"><h1 style="font-size:1.3em">${esc(title)}</h1><p>${esc(text)}</p>${
      link ? `<p><a href="${esc(link)}">Back to Dorks</a></p><script>location.href=${JSON.stringify(link).replaceAll("<", "\\u003c")}</script>` : ""
    }</body>`,
    { status, headers: { "content-type": "text/html; charset=utf-8" } },
  );
const back = (to: string, result: "connected" | "cancelled" | "error") => {
  const u = new URL(to);
  u.searchParams.set("boat", result);
  return u.href;
};

/** Boat's redirect after the owner chose: ?code&state, or ?error=access_denied. Tokens sealed; back to where they started. */
settingsApi.get(CALLBACK_PATH, async (c) => {
  const env = c.env as BoatAuthEnv;
  const state = c.req.query("state");
  const who = state ? await takeState(env, state) : null;
  if (!who) return page(400, "This link has expired", "Go back to Dorks and connect Boat again.");
  if (!can(await workspaceRole(env, who.org_id, who.user_id), { server: ["manage"] })) return page(403, "Boat was not connected", "You can no longer manage this workspace.");
  const code = c.req.query("code");
  if (!code) {
    const cancelled = c.req.query("error") === "access_denied";
    await publishSettings(renv(c), who.org_id);
    if (who.return_to) return c.redirect(back(who.return_to, cancelled ? "cancelled" : "error"), 302);
    return page(400, "Boat was not connected", cancelled ? "You cancelled the sign-in. Go back to Dorks to try again." : (c.req.query("error_description") ?? "Boat did not grant access."));
  }
  try {
    await connectWithCode(env, who.org_id, who.user_id, code, who.verifier, c.req.url);
  } catch (e) {
    console.error("boat oauth callback", e instanceof Error ? e.message : e);
    await publishSettings(renv(c), who.org_id);
    if (who.return_to) return c.redirect(back(who.return_to, "error"), 302);
    return page(502, "Boat was not connected", e instanceof Error ? e.message : String(e));
  }
  console.log(`boat oauth ${who.org_id.slice(0, 8)}: connected`);
  await publishSettings(renv(c), who.org_id);
  // What failed while Boat was gone runs again, after the owner is on their way back.
  waitUntil(retryAfterBoatReconnect(renv(c), who.org_id).catch((e) => console.error("boat reconnect: retry", e instanceof Error ? e.message : e)));
  if (!who.return_to) return page(200, "Boat is connected", "You can close this tab and go back to Dorks.");
  const to = back(who.return_to, "connected");
  return who.return_to.startsWith("dorks:") ? page(200, "Boat is connected", "Dorks didn’t open? Use the link below.", to) : c.redirect(to, 302);
});
