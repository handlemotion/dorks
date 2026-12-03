// apps/server's /api/settings for a cloud org (docs/org-runtime.md, phase 10): what the app reads on every start (its onboarding
// checklist, the new-session menu) and the agent/Boat credentials an owner or admin saves. A cloud org has no local settings: each
// field comes from the org's secrets, plan, GitHub App installations or builds; settings that only make sense for one computer
// (local access, the Boat CLI, a Boat environment for Codex) are answered as off and ignored on save. Antigravity's Google sign-in
// and Codex's ChatGPT sign-in run in a Boat sandbox (src/runtime/antigravity.ts, src/runtime/codex.ts): POST /api/antigravity/sign-in
// and /sign-in/finish, POST /api/codex/sign-in, /sign-in/finish and DELETE /api/codex/sign-in.
import { Hono, type Context } from "hono";
import { createMiddleware } from "hono/factory";
import { session, type AppEnv } from "../session";
import { can, workspaceRole } from "../teams";
import { fail } from "../util";
import { personalOwner } from "../github/member";
import { cancelDevinSignIn, DevinSignInError, finishDevinSignIn, startDevinSignIn } from "./devinSignIn";
import { DEVIN_CREDENTIALS } from "./devin";
import { defaultBuildId } from "./builds";
import { dorksBaseLabel, teamBase } from "./baseSnapshot";
import type { RuntimeEnv } from "./env";
import { claudeCodeMode, sleepMs } from "./lifecycle";
import { deleteSecret, getSecret, MAX_SECRET_BYTES, secretNames, SecretsUnavailable, setSecret } from "./secrets";
import { publishSettings } from "../realtime/index.ts";
import { AntigravityError, ANTIGRAVITY_TOKEN, antigravityModels, cancelSignIn, finishSignIn, GEMINI_API_KEY, signInView, signOut, startSignIn } from "./antigravity";
import * as codex from "./codex";
import { authorizeUrl, BOAT_OAUTH, BoatAuthError, CALLBACK_PATH, connectWithCode, disconnectBoat, oauthConfigured, safeReturnTo, takeState, type BoatAuthEnv } from "./boatAuth";
import { connectedMac } from "./local";

type SEnv = AppEnv & { Variables: { role: string } };
export const settingsApi = new Hono<SEnv>();
const renv = (c: Context<SEnv>) => c.env as RuntimeEnv;
const org = (c: Context<SEnv>) => c.req.param("orgId")!;

const member = createMiddleware<SEnv>(async (c, next) => {
  const role = await workspaceRole(c.env, org(c), c.get("userId"));
  if (!role) return fail(404, "not_found", "No such team");
  c.set("role", role);
  await next();
});

/** The Settings view (packages/client types.ts) of a cloud org. */
export async function cloudSettings(env: RuntimeEnv, orgId: string) {
  const [names, gh, defaultBuild, base, codeMode, personal] = await Promise.all([
    secretNames(env, orgId).catch((e) => (e instanceof SecretsUnavailable ? [] : Promise.reject(e))),
    env.DB.prepare("select account_login from github_installations where org_id = ? and suspended_at is null order by created_at limit 1").bind(orgId).first<{ account_login: string }>(),
    defaultBuildId(env, orgId),
    teamBase(env, orgId, { tolerant: true }),
    claudeCodeMode(env, orgId),
    personalOwner(env, orgId),
  ]);
  const has = new Set(names.map((n) => n.name));
  const hasCodex = has.has(codex.CODEX_AUTH);
  const boatConnected = has.has(BOAT_OAUTH) || has.has("BOAT_API_KEY");
  const [agySignIn, agyModels, codexSignIn, codexAccount, codexModels] = await Promise.all([
    personal ? signInView(env, orgId, has.has(ANTIGRAVITY_TOKEN)) : null,
    antigravityModels(env, orgId),
    codex.signInView(env, orgId, hasCodex),
    codex.codexAccount(env, orgId, hasCodex),
    codex.codexModels(env, orgId),
  ]);
  return {
    claudeToken: has.has("CLAUDE_CODE_OAUTH_TOKEN"),
    devinAvailable: !!personal,
    devinReady: !!personal && has.has(DEVIN_CREDENTIALS),
    // Antigravity: the owner's Google sign-in (agy's token file) in a personal workspace only, or a Gemini API key, as org secrets.
    antigravityAvailable: !!personal,
    antigravityToken: !!personal && has.has(ANTIGRAVITY_TOKEN),
    antigravityReady: has.has(GEMINI_API_KEY) || (!!personal && has.has(ANTIGRAVITY_TOKEN)),
    antigravitySignIn: agySignIn,
    antigravityModels: agyModels,
    // Codex: the org's ChatGPT sign-in (Codex's auth.json, an org secret), the sign-in to offer, and the plan's models.
    codexAccount,
    codexSignIn,
    codexModels,
    // Every cloud workspace connects its own Boat (Boat's sign-in, or a pasted key).
    boatKey: boatConnected,
    boatSignIn: boatSignInView(env, boatConnected),
    // Settings › Boat: Sign in with Boat (Connect / Disconnect), with a pasted key as the fallback below it.
    boatOAuth: { available: oauthConfigured(env), connected: has.has(BOAT_OAUTH), keySaved: has.has("BOAT_API_KEY") },
    github: gh ? { configured: true, login: gh.account_login } : { configured: false, login: null },
    boatOrg: null,
    boatEnvironment: null,
    // What sessions start from (the app's checklist "Prepare Boat" and canCreate read it): Dorks' published base snapshot as soon as Boat
    // is connected (src/runtime/baseSnapshot.ts), or the team's own. Never the share code itself.
    baseSnapshotId: base && (boatConnected || !base.managed) ? base.label : null,
    sleepMinutes: Math.round(sleepMs(env) / 60_000),
    commentPolicy: { mode: "all" as const },
    claudeCodeMode: codeMode,
    localAlwaysAllow: false,
    boxProvider: "boat",
    claudeModels: [],
    defaultBuildId: defaultBuild,
    sentry: { connected: false, org: null, url: null },
  };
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
  baseSnapshotId: "BOAT_SNAPSHOT",
};

const P = "/v1/orgs/:orgId/api/settings";
settingsApi.get(P, session, member, async (c) => {
  const [settings, macId] = await Promise.all([cloudSettings(renv(c), org(c)), connectedMac(renv(c), c.get("userId"))]);
  // Local sessions (src/runtime/macBox.ts) run on the reader's own Mac, so whether they can start is the reader's, not the org's.
  return c.json({ ...settings, local: macId ? { available: true } : { available: false, reason: "Open the Dorks app on your Mac, signed in, to run sessions there." } });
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
  const writes = Object.entries(patch).filter(([k]) => k in SECRET_OF);
  for (const [k, v] of writes) {
    if (typeof v !== "string" || new TextEncoder().encode(v).length > MAX_SECRET_BYTES) return fail(400, "invalid", `${k} must be a string`);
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
  if (writes.length || typeof patch.claudeCodeMode === "boolean") await publishSettings(renv(c), org(c));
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
    const v = await startSignIn(renv(c), org(c), c.get("userId"));
    await publishSettings(renv(c), org(c));
    return c.json({ antigravitySignIn: v });
  } catch (e) {
    return agyFail(e);
  }
});
settingsApi.post("/v1/orgs/:orgId/api/antigravity/sign-in/finish", session, member, async (c) => {
  const body = (await c.req.json().catch(() => null)) as { url?: unknown } | null;
  try {
    const v = await finishSignIn(renv(c), org(c), c.get("userId"), body?.url);
    await publishSettings(renv(c), org(c));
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
    return c.json({ url: await startDevinSignIn(env, org(c)) });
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
    await publishSettings(env, org(c));
    return c.json({});
  } catch (e) {
    if (e instanceof DevinSignInError) return devinFail(e);
    throw e;
  }
});

const codexManager = managerOf("Codex");
const codexFail = (e: unknown) => {
  if (e instanceof codex.CodexError) return fail(e.status, e.code, e.message);
  if (e instanceof SecretsUnavailable) return fail(503, "not_configured", "Org secrets are not configured on this server");
  throw e;
};
settingsApi.post("/v1/orgs/:orgId/api/codex/sign-in", session, member, codexManager, async (c) => {
  try {
    const v = await codex.startSignIn(renv(c), org(c), c.get("userId"));
    await publishSettings(renv(c), org(c));
    return c.json({ codexSignIn: v });
  } catch (e) {
    return codexFail(e);
  }
});
settingsApi.post("/v1/orgs/:orgId/api/codex/sign-in/finish", session, member, codexManager, async (c) => {
  const body = (await c.req.json().catch(() => null)) as { url?: unknown } | null;
  try {
    const v = await codex.finishSignIn(renv(c), org(c), c.get("userId"), body?.url);
    await publishSettings(renv(c), org(c));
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
  await publishSettings(renv(c), org(c));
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
  await publishSettings(renv(c), org(c));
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
  if (!who.return_to) return page(200, "Boat is connected", "You can close this tab and go back to Dorks.");
  const to = back(who.return_to, "connected");
  return who.return_to.startsWith("dorks:") ? page(200, "Boat is connected", "Dorks didn’t open? Use the link below.", to) : c.redirect(to, 302);
});
