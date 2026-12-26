// The Dorks GitHub App's routes: its webhook (signed with GITHUB_WEBHOOK_SECRET), and linking installations to an org. A member
// asks for the install URL (signed state: org, member, 30 minutes); GitHub sends them back to /v1/github/setup with the
// installation, which sends them on to authorize the App as themselves (OAuth, PKCE); /v1/github/callback links the installation
// only if that member can see it on GitHub (GET /user/installations), so nobody links an installation they do not have. The same
// authorization becomes the installer's own GitHub account (what their sessions commit and open PRs as), so installing needs no
// second round trip. The install link may name where to go afterwards (returnTo: the desktop's dorks://github, dorks.build's
// onboarding), signed into the state with the rest.
// The app reaches the connection under the org's UI API too (/v1/orgs/:orgId/api/github*), which the Mac's server forwards.
import { Hono, type Context } from "hono";
import { createMiddleware } from "hono/factory";
import { handleEvent, handleInstallation } from "../automations/webhook";
import { notifyPrSubscribers, reloadGithubIdentity } from "../runtime/github";
import { shipWebhook } from "../runtime/ships";
import { runWaitWebhook } from "../runtime/runWaits";
import { driftWebhook } from "../runtime/buildDrift";
import { session, type AppEnv } from "../session";
import { can, workspaceRole } from "../teams";
import { fail } from "../util";
import { getAuth, webOrigins } from "../auth";
import {
  configured,
  getInstallation,
  GithubAppError,
  installationsOfUser,
  installState,
  redeemInstallCode,
  linkInstallation,
  manageUrl,
  memberOAuthUrl,
  memberVerifier,
  readState,
  verifyWebhook,
  webUrl,
  type GithubAppEnv,
} from "./app";
import { adoptGrant, memberLogin, personalOwner, saveMemberGrant } from "./member";
import { personalOrgId } from "../personal-org";

type GEnv = AppEnv & { Variables: { role: string } };
export const githubRoutes = new Hono<GEnv>();
const genv = (c: Context<GEnv>) => c.env as GithubAppEnv;

/**
 * Where the member goes once GitHub is connected, as the app or the site asked (signed into the state, so GitHub's redirects keep it):
 * the desktop app (`dorks://github`, its deep link), dorks.build (onboarding; the local site too with DEV=1), or the app's own server
 * on this computer (http://127.0.0.1 or localhost, any port: a browser on the Mac's server). Anything else is dropped (null).
 */
export function safeReturnTo(env: GithubAppEnv, raw: unknown): string | null {
  if (typeof raw !== "string" || !raw || raw.length > 512) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol === "dorks:") return url.host === "github" ? url.href : null;
  if (url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost")) return url.href;
  return webOrigins(env as never as Env).includes(url.origin) ? url.href : null;
}

/** Webhooks larger than this are not ones automations read (GitHub caps payloads at 25 MB). */
const MAX_WEBHOOK_BYTES = 5 * 1024 * 1024;

githubRoutes.post("/v1/github/webhook", async (c) => {
  const secret = genv(c).GITHUB_APP_WEBHOOK_SECRET;
  if (!secret) return fail(503, "not_configured", "The Dorks GitHub App is not configured on this server");
  const raw = await c.req.arrayBuffer();
  if (raw.byteLength > MAX_WEBHOOK_BYTES) return fail(413, "too_large", "Payload too large");
  if (!(await verifyWebhook(secret, raw, c.req.header("x-hub-signature-256") ?? null))) return fail(401, "bad_signature", "Bad signature");
  const name = c.req.header("x-github-event") ?? "";
  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(new TextDecoder().decode(raw));
  } catch {
    return fail(400, "invalid", "Body is not JSON");
  }
  if (name === "ping") return c.json({ ok: true });
  await handleInstallation(genv(c), name, payload);
  const result = await handleEvent(genv(c), name, payload as never);
  // Ship cards (src/runtime/ships.ts): a followed PR merged into the default branch starts a ship (before closing ends the
  // subscription below); runs, checks, statuses and deployments read the repository's open ships again after the answer.
  const defer = (p: Promise<unknown>) => {
    try {
      c.executionCtx.waitUntil(p);
    } catch {
      void p; // no execution context (tests): it runs on its own
    }
  };
  const ships = await shipWebhook(genv(c), name, payload as never, defer);
  // A merged PR that changes a lockfile or toolchain file under a build's image (src/runtime/buildDrift.ts): read after the answer.
  defer(driftWebhook(genv(c), name, payload as never).catch((e) => console.error("builds: drift webhook", e instanceof Error ? e.message : e)));
  // Workers asleep until this run ends (src/runtime/runWaits.ts).
  defer(runWaitWebhook(genv(c), name, payload as never).catch((e) => console.error("run waits: webhook", e instanceof Error ? e.message : e)));
  // PRs that cloud sessions follow (subscribe_pr): reviews, comments, CI, conflicts, closing, as notify commands.
  const notified = await notifyPrSubscribers(genv(c), name, payload as never, c.req.header("x-github-delivery") ?? null, defer);
  return c.json({ ok: true, delivery: c.req.header("x-github-delivery") ?? null, ...result, notified, ...ships }, 202);
});

const member = createMiddleware<GEnv>(async (c, next) => {
  const role = await workspaceRole(c.env, c.req.param("orgId")!, c.get("userId"));
  if (!role) return fail(404, "not_found", "No such team");
  c.set("role", role);
  await next();
});
const admin = createMiddleware<GEnv>(async (c, next) => {
  if (!can(c.get("role"), { server: ["manage"] })) return fail(403, "forbidden", "Only an owner or admin of this team can connect GitHub");
  await next();
});

/**
 * The org's App installations: {configured, app, installations: [{id, account, accountType, suspended, manageUrl}]}. Members.
 * manageUrl is GitHub's settings page for the installation, where its owner adds repositories.
 */
const connection = async (c: Context<GEnv>) => {
  const env = genv(c);
  const orgId = c.req.param("orgId")!;
  const userId = c.get("userId");
  // The reader's own GitHub account lives in their personal workspace; their sessions in a team commit as it too.
  const own = await personalOrgId(env.DB, userId);
  const { results } = await c.env.DB.prepare("select installation_id, account_login, account_type, suspended_at from github_installations where org_id = ? order by created_at")
    .bind(orgId)
    .all<{ installation_id: number; account_login: string; account_type: string | null; suspended_at: number | null }>();
  return c.json({
    configured: configured(genv(c)),
    app: genv(c).GITHUB_APP_SLUG ?? null,
    ...(own && env.GITHUB_APP_CLIENT_ID && env.GITHUB_APP_CLIENT_SECRET ? { memberAccount: await memberLogin(env, own, userId) } : {}),
    installations: results.map((r) => {
      const inst = { id: r.installation_id, account: r.account_login, accountType: r.account_type };
      return { ...inst, suspended: r.suspended_at !== null, manageUrl: manageUrl(genv(c), inst) };
    }),
  });
};

/** -> {url}: where to install the App (or add repositories to it) for this org; {returnTo} is where GitHub's round trip ends. Admins. */
const install = async (c: Context<GEnv>) => {
  const env = genv(c);
  if (!configured(env) || !env.GITHUB_APP_SLUG) return fail(503, "not_configured", "The Dorks GitHub App is not configured on this server");
  const body = (await c.req.json().catch(() => ({}))) as { returnTo?: unknown };
  const state = await installState(env, c.req.param("orgId")!, c.get("userId"), Date.now(), undefined, safeReturnTo(env, body.returnTo));
  return c.json({ url: `${webUrl(env)}/apps/${env.GITHUB_APP_SLUG}/installations/new?state=${encodeURIComponent(state)}` });
};

/** -> {url}: authorize the App as the member's own GitHub account, saved in their personal workspace (from any workspace of theirs). */
const authorizeMember = async (c: Context<GEnv>) => {
  const env = genv(c);
  const userId = c.get("userId");
  const orgId = await personalOrgId(env.DB, userId);
  if (!orgId) return fail(404, "not_found", "You have no personal workspace");
  if (!env.GITHUB_APP_CLIENT_ID || !env.GITHUB_APP_CLIENT_SECRET) return fail(503, "not_configured", "GitHub authorization is unavailable.");
  const body = (await c.req.json().catch(() => ({}))) as { returnTo?: unknown };
  const state = await installState(env, orgId, userId, Date.now(), undefined, safeReturnTo(env, body.returnTo), true);
  c.header("Cache-Control", "no-store");
  return c.json({ url: await memberOAuthUrl(env, state) });
};

/**
 * {code, state} -> {account, installation?}: the app finishes an authorization GitHub sent back to it (see `handOff`) with its own
 * session, which must be the member who started it. A member authorization saves their own GitHub account; an install's links the
 * installation and saves the installer's account too. `account` is the login their sessions now use (null: none).
 */
const finishAuthorize = async (c: Context<GEnv>) => {
  const env = genv(c);
  const userId = c.get("userId");
  const body = (await c.req.json().catch(() => ({}))) as { code?: unknown; state?: unknown };
  if (typeof body.code !== "string" || !body.code || typeof body.state !== "string" || !body.state) return fail(400, "invalid", "Expected {code, state}");
  const who = await readState(env, body.state);
  if (!who?.member && !who?.installationId) return fail(400, "expired", "This GitHub authorization expired. Start again from Settings.");
  if (who.userId !== userId) return fail(403, "forbidden", "This GitHub authorization was started by another Dorks account.");
  if (who.member && (await personalOwner(env, who.orgId)) !== userId) return fail(403, "forbidden", "This GitHub authorization was started by another Dorks account.");
  if (who.installationId && !(await workspaceRole(env, who.orgId, userId))) return fail(403, "forbidden", "You are no longer a member of this team.");
  c.header("Cache-Control", "no-store");
  try {
    if (who.member) return c.json({ account: await finishMember(c, who, body.state, body.code) });
    const { installation, account } = await finishInstall(c, { ...who, installationId: who.installationId! }, body.state, body.code, true);
    return c.json({ account, installation });
  } catch (e) {
    if (e instanceof GithubAppError) return fail(e.status === 403 ? 403 : 502, e.status === 403 ? "forbidden" : "github_error", e.message);
    throw e;
  }
};

for (const base of ["/v1/orgs/:orgId/github", "/v1/orgs/:orgId/api/github"]) {
  githubRoutes.get(base, session, member, connection);
  githubRoutes.post(`${base}/install`, session, member, admin, install);
  githubRoutes.post(`${base}/authorize`, session, member, authorizeMember);
  githubRoutes.post(`${base}/authorize/finish`, session, member, finishAuthorize);
}

githubRoutes.delete("/v1/orgs/:orgId/github/installations/:id", session, member, admin, async (c) => {
  const res = await c.env.DB.prepare("delete from github_installations where org_id = ? and installation_id = ?")
    .bind(c.req.param("orgId")!, Number(c.req.param("id")))
    .run();
  if (!res.meta.changes) return fail(404, "not_found", "No such installation");
  return c.json({});
});

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

/** A plain page on the Worker: GitHub's round trip ends on one when it has nowhere to send the member back to, or fails. */
const page = (status: number, title: string, text: string, link?: { href: string; label: string; open?: boolean }) =>
  new Response(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc(title)}</title><body style="font:16px system-ui;max-width:32em;margin:4em auto;padding:0 1em"><h1 style="font-size:1.3em">${esc(title)}</h1><p>${esc(text)}</p>${
      link
        ? `<p><a href="${esc(link.href)}" style="display:inline-block;padding:.5em 1em;border-radius:6px;background:#111;color:#fff;text-decoration:none">${esc(link.label)}</a></p>${link.open ? `<script>location.href=${JSON.stringify(link.href).replaceAll("<", "\\u003c")}</script>` : ""}`
        : ""
    }</body>`,
    { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer" } },
  );

/** The return target with how it went: ?github=connected (and the account), or ?github=error. */
const back = (returnTo: string, result: "connected" | "error", account?: string) => {
  const u = new URL(returnTo);
  u.searchParams.set("github", result);
  if (account) u.searchParams.set("account", account);
  else u.searchParams.delete("account");
  return u.href;
};
const backLink = (returnTo: string | undefined) => (returnTo ? { href: back(returnTo, "error"), label: "Back to Dorks" } : undefined);

const reloadIdentities = (c: Context<GEnv>, orgId: string, userId: string) => {
  const reload = reloadGithubIdentity(genv(c), orgId, userId).catch(() => console.error("github: could not reload session identities"));
  try {
    c.executionCtx.waitUntil(reload);
  } catch {
    void reload; // no execution context (tests): it runs on its own
  }
};

/** Redeems a member's authorization code (state signed by `authorizeMember`) and saves the grant in their personal workspace. */
async function finishMember(c: Context<GEnv>, who: { orgId: string; userId: string }, state: string, code: string) {
  const env = genv(c);
  const account = await saveMemberGrant(env, who.orgId, who.userId, code, await memberVerifier(env, state));
  reloadIdentities(c, who.orgId, who.userId);
  return account;
}

/**
 * Redeems an install's authorization code (state signed by `/v1/github/setup`, PKCE), links the installation if that GitHub account
 * can see it (403 otherwise), and, when `adopt` (the finisher is proven to be the member who started it), saves the same grant as the
 * installer's own GitHub account. -> the installation's account and the login the installer's sessions now use.
 */
async function finishInstall(c: Context<GEnv>, who: { orgId: string; userId: string; installationId: number }, state: string, code: string, adopt: boolean) {
  const env = genv(c);
  const { token, grant } = await redeemInstallCode(env, code, await memberVerifier(env, state));
  if (!(await installationsOfUser(env, token)).includes(who.installationId)) throw new GithubAppError(403, "Your GitHub account cannot see this installation.");
  const inst = await getInstallation(env, who.installationId);
  await linkInstallation(env, who.orgId, inst, who.userId);
  let account: string | null = null;
  if (adopt && grant) {
    try {
      const own = await adoptGrant(env, who.userId, grant);
      account = own.account;
      if (own.saved) reloadIdentities(c, (await personalOrgId(env.DB, who.userId))!, who.userId);
    } catch (e) {
      // The installation is linked either way; the member can still authorize their account from Settings.
      console.error("github: could not save the installer's account", e instanceof Error ? e.message : e);
    }
  }
  return { installation: inst.account?.login, account };
}

/**
 * Whether GitHub's round trip ends in the app, which finishes it with its own session (`authorize/finish`) because this browser is
 * usually not signed in to Dorks: a client that can asks with `handoff=1` in its returnTo (signed into the state); the desktop's
 * member authorization always could. Only the member who started it can finish it: the code is bound to the state's PKCE verifier,
 * which only this Worker derives, and the finish needs that member's Dorks session.
 */
const handsOff = (returnTo: string | undefined, member: boolean) => {
  if (!returnTo) return false;
  if (member && returnTo.startsWith("dorks:")) return true;
  return new URL(returnTo).searchParams.get("handoff") === "1";
};

/** The return target with GitHub's code and state for the app to finish: the desktop app by its dorks:// link, a page by redirect. */
const handOff = (c: Context<GEnv>, returnTo: string, code: string, state: string) => {
  const to = new URL(returnTo);
  to.searchParams.delete("handoff");
  to.searchParams.set("code", code);
  to.searchParams.set("state", state);
  if (to.protocol === "dorks:") return page(200, "Finish in Dorks", "Dorks finishes connecting GitHub. Dorks didn’t open? Use the button below.", { href: to.href, label: "Open Dorks", open: true });
  c.header("Cache-Control", "no-store");
  c.header("Referrer-Policy", "no-referrer");
  return c.redirect(to.href, 302);
};

/**
 * GitHub's way back from a member's authorization. The app hands it off (`handsOff`). A web page that does not finishes here, with
 * this browser's Dorks session.
 */
async function memberCallback(c: Context<GEnv>, who: { orgId: string; userId: string; returnTo?: string }, state: string, code: string | undefined) {
  const env = genv(c);
  const link = backLink(who.returnTo);
  if (!code) return page(400, "GitHub authorization canceled", "You can start again from Settings.", link);
  if (who.returnTo && handsOff(who.returnTo, true)) return handOff(c, who.returnTo, code, state);
  const browser = await getAuth(c.env).api.getSession({ headers: c.req.raw.headers });
  if (browser?.user.id !== who.userId || (await personalOwner(env, who.orgId)) !== who.userId)
    return page(403, "Sign in to Dorks", "Sign in to your Dorks account in this browser, then start GitHub authorization again from Settings.", link);
  try {
    const account = await finishMember(c, who, state, code);
    const message = `Your workers can now commit and open pull requests as @${account}.`;
    if (!who.returnTo) return page(200, "GitHub account connected", message);
    return c.redirect(back(who.returnTo, "connected", account), 302);
  } catch (e) {
    if (e instanceof GithubAppError) return page(502, "GitHub authorization failed", e.message, link);
    throw e;
  }
}

/** GitHub's redirect after an install or a change to it (the App's setup URL): ?installation_id, setup_action, state. */
githubRoutes.get("/v1/github/setup", async (c) => {
  const env = genv(c);
  const id = Number(c.req.query("installation_id"));
  const state = c.req.query("state");
  // Repositories changed in the installation's settings on GitHub (no state from us): nothing to link, Dorks reads the list again.
  if (id && !state && c.req.query("setup_action") === "update") return page(200, "Your changes are saved", "Dorks shows the repositories you chose within a minute. You can close this page.");
  if (!id || !state) return page(400, "Something is missing", "Open GitHub from the Dorks app to connect it to your team.");
  const who = await readState(env, state);
  if (!who || who.member) return page(400, "This link has expired", "Start again from the Dorks app.");
  if (!env.GITHUB_APP_CLIENT_ID || !env.GITHUB_APP_CLIENT_SECRET) return page(503, "GitHub is not set up here yet", "The Dorks GitHub App is not configured on this server.", backLink(who.returnTo));
  // Next: prove on GitHub that this member can see the installation, as the GitHub account that becomes their own.
  return c.redirect(await memberOAuthUrl(env, await installState(env, who.orgId, who.userId, Date.now(), id, who.returnTo)), 302);
});

/**
 * The App's OAuth callback: ?code, state (with the installation from the setup step). An app that finishes on its own gets the code
 * (`handOff`). Otherwise it links here and sends the member back to where they started (the state's returnTo, with
 * ?github=connected): a web page by redirect, the desktop app by its dorks:// link from a page that opens it and keeps a button for
 * it. Without a returnTo it ends on a page. Here the grant becomes the installer's own only when this browser is signed in to Dorks
 * as them: otherwise anyone who got a member to click through could make that member's GitHub account theirs.
 */
githubRoutes.get("/v1/github/callback", async (c) => {
  const env = genv(c);
  const code = c.req.query("code");
  const state = c.req.query("state");
  const who = state ? await readState(env, state) : null;
  if (state && who?.member) return memberCallback(c, who, state, code);
  if (!who?.installationId) return page(400, "This link has expired", "Start again from the Dorks app.");
  const fail_ = backLink(who.returnTo);
  if (!code) return page(400, "GitHub did not sign you in", "Start again from the Dorks app, and authorize Dorks Agents on GitHub when asked.", fail_);
  if (!(await workspaceRole(env, who.orgId, who.userId))) return page(403, "Not your team", "You are no longer a member of this team.", fail_);
  if (who.returnTo && handsOff(who.returnTo, false)) return handOff(c, who.returnTo, code, state!);
  try {
    const browser = await getAuth(c.env)
      .api.getSession({ headers: c.req.raw.headers })
      .catch(() => null);
    const { installation: account } = await finishInstall(c, { ...who, installationId: who.installationId }, state!, code, browser?.user.id === who.userId);
    const text = `Dorks can now see the repositories of ${account ?? "the account"} you chose.`;
    if (!who.returnTo) return page(200, "GitHub is connected", `${text} You can close this page.`);
    const to = back(who.returnTo, "connected", account);
    if (who.returnTo.startsWith("dorks:")) return page(200, "GitHub is connected", `${text} Dorks didn’t open? Use the button below.`, { href: to, label: "Open Dorks", open: true });
    return c.redirect(to, 302);
  } catch (e) {
    if (e instanceof GithubAppError && e.status === 403) return page(403, "Not your installation", e.message, fail_);
    if (e instanceof GithubAppError) return page(e.status >= 500 ? 502 : e.status, "GitHub could not be reached", e.message, fail_);
    throw e;
  }
});

// --- DEV=1 only: link an installation without GitHub, for scripts/automations-smoke.mjs.
githubRoutes.post("/v1/dev/github/orgs/:orgId/installations", async (c) => {
  if (c.env.DEV !== "1") return fail(404, "not_found", "Not found");
  const b = (await c.req.json().catch(() => ({}))) as { id?: number; account?: string };
  if (!b.id || !b.account) return fail(400, "invalid", "Expected {id, account}");
  await linkInstallation(genv(c), c.req.param("orgId")!, { id: b.id, account: { login: b.account, type: "Organization" } }, null);
  return c.json({});
});
