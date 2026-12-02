// MCP OAuth sign-in for an org's remote servers (Customize; handlemotion/dorks apps/server/src/services/mcpOAuth.ts, docs/mcp.md
// "OAuth"). An owner or admin signs in in a browser; the Worker discovers the authorization server, selects its OAuth client, runs the
// code flow with PKCE and a resource indicator, and seals the tokens with the server's other values in D1.
// Agents never see the refresh token: the bridge proxies the server and asks for a current access token (rpc `mcp_token`).
//
// What apps/server keeps in memory lives in D1 here, because a Worker has many isolates and no memory shared between them:
//  - pending sign-ins (org_mcp_oauth_pending, ten minutes), consumed by the callback with one `delete ... returning`;
//  - the one-refresh-at-a-time lock: a lease on the server's row (refresh_lease, refresh_until), taken with a compare-and-set on its
//    envelope; whoever does not hold it waits for the new token to land.
import type { RuntimeEnv } from "./env";
import { open, saveOAuth, serverRow, type McpServerSealed } from "./mcp";
import {
  authorizeUrl,
  CALLBACK_PATH,
  discover,
  GrantGone,
  isFresh,
  oauthClient,
  OAuthError,
  oauthFail,
  PENDING_MS,
  randomToken,
  sha256b64url,
  tokenRequest,
  type OAuthSealed,
  type OAuthTokens,
} from "./mcpOAuthFlow";
import { openOrg, sealOrg } from "./secrets";

/** A lease outlives the token request's own timeout (10 s), so a live refresher never loses it. */
const LEASE_MS = 30_000;
/** How long an `mcp_token` waits for another isolate's refresh (the bridge's rpc timeout is 60 s). */
const WAIT_MS = 20_000;
const POLL_MS = 250;

const pendingPurpose = (name: string, stateHash: string) => `mcp-oauth-pending|${name}|${stateHash}`;
const sealedOf = (sealed: McpServerSealed, name: string): OAuthSealed => sealed.oauth ?? oauthFail("invalid", `${name} has no sign-in; start it from Customize`);

/** Where the browser comes back: this Worker's public origin (BETTER_AUTH_URL), else the origin the request reached. */
export const callbackUri = (env: RuntimeEnv, requestUrl: string) => `${new URL(env.BETTER_AUTH_URL || requestUrl).origin}${CALLBACK_PATH}`;

/** A sign-in page for the server `name`: the owner opens it in a browser, which comes back to `<this Worker>/oauth/mcp/callback`. */
export async function startMcpSignIn(env: RuntimeEnv, orgId: string, name: string, redirectUri: string): Promise<{ url: string }> {
  const row = (await serverRow(env, orgId, name)) ?? oauthFail("not_found", "no such server");
  if (row.transport !== "http") oauthFail("invalid", "only a remote server signs in");
  const sealed = await open(env, row);
  const url = sealed.url ?? row.url ?? "";
  const d = await discover(fetch, url, sealed.headers);
  if (!d) return oauthFail("invalid", `${name} does not ask for a sign-in. If it needs a token, add it as a header.`);
  const prev = sealed.oauth;
  const client = await oauthClient(fetch, d, redirectUri, name, prev);
  const { registrationEndpoint: _, supportsClientMetadata: __, ...where } = d;
  sealed.oauth = { ...where, client, tokens: prev?.tokens };
  if (!(await saveOAuth(env, orgId, name, row.oauth ?? "signed_out", sealed, false, row.secrets_enc))) oauthFail("failed", `${name} changed meanwhile; try again`);

  const verifier = randomToken();
  const state = randomToken();
  const stateHash = await sha256b64url(state);
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare("delete from org_mcp_oauth_pending where expires_at < ?").bind(now),
    env.DB.prepare("insert into org_mcp_oauth_pending (state_hash, org_id, name, verifier_enc, expires_at) values (?, ?, ?, ?, ?)").bind(
      stateHash,
      orgId,
      name,
      await sealOrg(env, orgId, pendingPurpose(name, stateHash), verifier),
      now + PENDING_MS,
    ),
  ]);
  return { url: await authorizeUrl(d, client, verifier, state) };
}

/** The callback the authorization server sends the browser to. Never throws: its answer is a page for the owner. */
export async function finishMcpSignIn(env: RuntimeEnv, q: { state?: string; code?: string; error?: string; error_description?: string }): Promise<{ ok: boolean; message: string }> {
  const expired = { ok: false, message: "This sign-in expired. Start it again from Customize." };
  if (!q.state || q.state.length > 256) return expired;
  const stateHash = await sha256b64url(q.state);
  // Single use across isolates: whoever deletes the row has the sign-in.
  const p = await env.DB.prepare("delete from org_mcp_oauth_pending where state_hash = ? returning org_id, name, verifier_enc, expires_at")
    .bind(stateHash)
    .first<{ org_id: string; name: string; verifier_enc: string; expires_at: number }>();
  if (!p || p.expires_at < Date.now()) return expired;
  if (q.error || !q.code) return { ok: false, message: `${p.name}: ${q.error_description || q.error || "no code came back"}` };
  try {
    const verifier = await openOrg(env, p.org_id, pendingPurpose(p.name, stateHash), p.verifier_enc);
    const row = (await serverRow(env, p.org_id, p.name)) ?? oauthFail("not_found", `${p.name} was removed`);
    const sealed = await open(env, row);
    const o = sealedOf(sealed, p.name);
    o.tokens = await tokenRequest(fetch, o, { grant_type: "authorization_code", code: q.code, code_verifier: verifier });
    if (!(await saveOAuth(env, p.org_id, p.name, "signed_in", sealed, true, row.secrets_enc))) oauthFail("failed", `${p.name} changed during the sign-in; start it again`);
    return { ok: true, message: `Signed in to ${p.name}. Agents get its tools from their next turn. You can close this tab.` };
  } catch (e) {
    const why = e instanceof OAuthError ? e.message : e instanceof GrantGone ? `the server refused the code (${e.message})` : "something went wrong";
    if (!(e instanceof OAuthError || e instanceof GrantGone)) console.error("mcp oauth callback", e instanceof Error ? e.message : e);
    return { ok: false, message: `${p.name}: ${why}` };
  }
}

export interface AccessToken {
  authorization: string;
  expiresAt: number | null;
}

/**
 * A current access token for a session's bridge (`mcp_token {name, stale?}`). `stale` is a token the server just refused: while it
 * is still the saved one, it is refreshed even if it has not expired. One refresh at a time per server, across isolates: the refresher
 * holds the row's lease; the others wait for the token it saves. A grant that is gone signs the server out.
 */
export async function mcpAccessToken(env: RuntimeEnv, orgId: string, name: unknown, staleArg?: unknown): Promise<AccessToken> {
  if (typeof name !== "string") return oauthFail("invalid", "name is required");
  const stale = typeof staleArg === "string" ? staleArg : undefined;
  const deadline = Date.now() + WAIT_MS;
  for (;;) {
    const row = await serverRow(env, orgId, name);
    if (!row || row.oauth !== "signed_in") return oauthFail("not_configured", `Sign in to ${name} in Customize.`);
    const sealed = await open(env, row);
    const o = sealedOf(sealed, name);
    const t = o.tokens;
    const now = Date.now();
    if (t && isFresh(t, stale, now)) return { authorization: `Bearer ${t.access}`, expiresAt: t.expiresAt };
    if (!t?.refresh) return signOut(env, orgId, name, sealed, row.secrets_enc, "its token expired");
    // The lease, on the envelope just read: if another refresh committed meanwhile, this fails and the loop sees its token.
    const lease = crypto.randomUUID();
    const { meta } = await env.DB.prepare(
      "update org_mcp_servers set refresh_lease = ?, refresh_until = ? where org_id = ? and name = ? and secrets_enc = ? and (refresh_until is null or refresh_until < ?)",
    )
      .bind(lease, now + LEASE_MS, orgId, name, row.secrets_enc, now)
      .run();
    if (meta.changes) return refreshWithLease(env, orgId, name, o, t.refresh, sealed, row.secrets_enc, lease);
    if (Date.now() > deadline) return oauthFail("failed", `${name}'s token is being refreshed; try again`);
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
}

async function refreshWithLease(env: RuntimeEnv, orgId: string, name: string, o: OAuthSealed, refresh: string, sealed: McpServerSealed, from: string, lease: string): Promise<AccessToken> {
  try {
    let tokens: OAuthTokens;
    try {
      tokens = await tokenRequest(fetch, o, { grant_type: "refresh_token", refresh_token: refresh });
    } catch (e) {
      if (e instanceof GrantGone) return await signOut(env, orgId, name, sealed, from, "its sign-in was revoked or expired");
      throw e;
    }
    await commitTokens(env, orgId, name, refresh, tokens, lease);
    return { authorization: `Bearer ${tokens.access}`, expiresAt: tokens.expiresAt };
  } finally {
    // Released by the commit already when it landed; this covers a failure (a lapsed lease would free it in LEASE_MS anyway).
    await env.DB.prepare("update org_mcp_servers set refresh_lease = null, refresh_until = null where org_id = ? and name = ? and refresh_lease = ?")
      .bind(orgId, name, lease)
      .run()
      .catch(() => {});
  }
}

/**
 * Saves refreshed tokens onto the row as it is now (as apps/server's commitTokens). An edit made during the request (a header, say) is
 * kept; a sign-out, a new sign-in or a removal wins, and the refreshed tokens are dropped.
 */
async function commitTokens(env: RuntimeEnv, orgId: string, name: string, usedRefresh: string, tokens: OAuthTokens, lease: string): Promise<void> {
  for (let i = 0; i < 3; i++) {
    const row = await serverRow(env, orgId, name);
    if (row?.oauth !== "signed_in") break;
    const sealed = await open(env, row);
    if (sealed.oauth?.tokens?.refresh !== usedRefresh) break;
    sealed.oauth.tokens = tokens;
    if (await saveOAuth(env, orgId, name, "signed_in", sealed, false, row.secrets_enc, lease)) return;
  }
  oauthFail("not_configured", `${name} was signed out or changed. Sign in again in Customize.`);
}

async function signOut(env: RuntimeEnv, orgId: string, name: string, sealed: McpServerSealed, from: string, why: string): Promise<never> {
  if (sealed.oauth) delete sealed.oauth.tokens;
  await saveOAuth(env, orgId, name, "signed_out", sealed, false, from);
  return oauthFail("not_configured", `${name}: ${why}. Sign in again in Customize.`);
}

/** Forgets the tokens (the registration stays, so the next sign-in is one click); awake agents drop the server. */
export async function signOutMcp(env: RuntimeEnv, orgId: string, name: string): Promise<void> {
  const row = (await serverRow(env, orgId, name)) ?? oauthFail("not_found", "no such server");
  if (!row.oauth) oauthFail("invalid", `${name} has no sign-in`);
  const sealed = await open(env, row);
  if (sealed.oauth) delete sealed.oauth.tokens;
  if (!(await saveOAuth(env, orgId, name, "signed_out", sealed, true, row.secrets_enc))) oauthFail("failed", `${name} changed meanwhile; try again`);
}
