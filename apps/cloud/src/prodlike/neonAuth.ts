// Prod-like testing, v1: the org's connection to its own Neon account. The main path is Neon's OAuth (one button: Connect Neon), a
// confidential client with PKCE; Neon grants OAuth clients to partners only (docs/prod-like-testing.md, "Connect Neon"), so until
// Dorks has one (NEON_OAUTH_CLIENT_ID and NEON_OAUTH_CLIENT_SECRET) the settings page offers an API key instead, as an option.
// Either way the token is sealed under the org's key and never leaves the Worker: boxes get only their own branch's URL.
import { webOrigins } from "../auth";
import type { RuntimeEnv } from "../runtime/env";
import { openOrg, sealOrg } from "../runtime/secrets";
import { ProviderError } from "./providers";

export type ProdlikeEnv = RuntimeEnv & {
  NEON_OAUTH_CLIENT_ID?: string;
  NEON_OAUTH_CLIENT_SECRET?: string;
  /** Neon's OAuth server; a stand-in for tests (DEV=1). */
  NEON_OAUTH_URL?: string;
  /** Neon's API; a stand-in for tests (DEV=1). */
  NEON_API_URL?: string;
  /** The hosted Verification: an API key of Dorks' own Neon organization, where each org gets a project of its own. */
  DORKS_NEON_API_KEY?: string;
  DORKS_NEON_ORG_ID?: string;
};
export const hostedConfigured = (env: ProdlikeEnv) => !!env.DORKS_NEON_API_KEY;

export const NEON_OAUTH = "https://oauth2.neon.tech";
/** What setup does: list projects, branch them (the scrubbed parent, the boxes' branches), and make one for a URL source's copy. */
export const NEON_SCOPES = [
  "openid",
  "offline",
  "offline_access",
  "urn:neoncloud:projects:create",
  "urn:neoncloud:projects:read",
  "urn:neoncloud:projects:update",
  "urn:neoncloud:projects:delete",
  "urn:neoncloud:orgs:read",
];
export const CALLBACK_PATH = "/v1/prodlike/neon/callback";
const STATE_TTL_MS = 30 * 60_000;
const PURPOSE = "prodlike-neon";

export type NeonToken = { method: "oauth"; access: string; refresh: string | null; expiresAt: number } | { method: "api_key"; apiKey: string };

export const oauthConfigured = (env: ProdlikeEnv) => !!(env.NEON_OAUTH_CLIENT_ID && env.NEON_OAUTH_CLIENT_SECRET);
const oauthBase = (env: ProdlikeEnv) => ((env.DEV === "1" && env.NEON_OAUTH_URL) || NEON_OAUTH).replace(/\/$/, "");
export const neonApiBase = (env: ProdlikeEnv) => (env.DEV === "1" && env.NEON_API_URL ? env.NEON_API_URL.replace(/\/$/, "") : undefined);
export const callbackUri = (env: ProdlikeEnv, requestUrl: string) => `${new URL(env.BETTER_AUTH_URL || requestUrl).origin}${CALLBACK_PATH}`;

const b64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
const random = (n = 32) => b64url(crypto.getRandomValues(new Uint8Array(n)));

/**
 * Where the owner goes once Neon is connected: the desktop app (dorks://prodlike), the app on this computer (http://127.0.0.1 or
 * localhost, any port), or one of the web origins the Worker trusts. Anything else is dropped.
 */
export function safeReturnTo(env: ProdlikeEnv, raw: unknown): string | null {
  if (typeof raw !== "string" || !raw || raw.length > 512) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol === "dorks:") return url.host === "prodlike" || url.host === "settings" ? url.href : null;
  if (url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost")) return url.href;
  return webOrigins(env as never as Env).includes(url.origin) ? url.href : null;
}

/** The authorize URL for this org and member; the verifier waits in D1 for the callback. */
export async function authorizeUrl(env: ProdlikeEnv, orgId: string, userId: string, requestUrl: string, returnTo: string | null): Promise<string> {
  const state = random();
  const verifier = random(48);
  const challenge = b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare("delete from prodlike_oauth_states where expires_at < ?").bind(now),
    env.DB.prepare("insert into prodlike_oauth_states (state, org_id, user_id, verifier, return_to, expires_at) values (?, ?, ?, ?, ?, ?)").bind(
      state,
      orgId,
      userId,
      verifier,
      returnTo,
      now + STATE_TTL_MS,
    ),
  ]);
  const u = new URL(`${oauthBase(env)}/oauth2/auth`);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("client_id", env.NEON_OAUTH_CLIENT_ID!);
  u.searchParams.set("redirect_uri", callbackUri(env, requestUrl));
  u.searchParams.set("scope", NEON_SCOPES.join(" "));
  u.searchParams.set("state", state);
  u.searchParams.set("code_challenge", challenge);
  u.searchParams.set("code_challenge_method", "S256");
  return u.href;
}

/** The state of a callback, used once: who started it and where they go back to. */
export async function takeState(env: ProdlikeEnv, state: string) {
  const r = await env.DB.prepare("delete from prodlike_oauth_states where state = ? returning org_id, user_id, verifier, return_to, expires_at")
    .bind(state)
    .first<{ org_id: string; user_id: string; verifier: string; return_to: string | null; expires_at: number }>();
  return r && r.expires_at > Date.now() ? r : null;
}

async function tokenCall(env: ProdlikeEnv, body: Record<string, string>): Promise<NeonToken & { method: "oauth" }> {
  const res = await fetch(`${oauthBase(env)}/oauth2/token`, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      accept: "application/json",
      authorization: `Basic ${btoa(`${encodeURIComponent(env.NEON_OAUTH_CLIENT_ID!)}:${encodeURIComponent(env.NEON_OAUTH_CLIENT_SECRET!)}`)}`,
    },
    body: new URLSearchParams(body),
  });
  const j = (await res.json().catch(() => null)) as { access_token?: string; refresh_token?: string; expires_in?: number; error?: string; error_description?: string } | null;
  if (!res.ok || !j?.access_token) throw new ProviderError(`Neon sign-in: ${j?.error_description ?? j?.error ?? res.status}`, res.status >= 500);
  return { method: "oauth", access: j.access_token, refresh: j.refresh_token ?? body.refresh_token ?? null, expiresAt: Date.now() + (j.expires_in ?? 3600) * 1000 };
}

export const exchangeCode = (env: ProdlikeEnv, code: string, verifier: string, requestUrl: string) =>
  tokenCall(env, { grant_type: "authorization_code", code, redirect_uri: callbackUri(env, requestUrl), code_verifier: verifier });

export const sealToken = (env: RuntimeEnv, orgId: string, t: NeonToken) => sealOrg(env, orgId, PURPOSE, JSON.stringify(t));
const openToken = async (env: RuntimeEnv, orgId: string, enc: string) => JSON.parse(await openOrg(env, orgId, PURPOSE, enc)) as NeonToken;

export class NotConnected extends Error {}

/**
 * A bearer for Neon's API on the org's behalf: the API key, or an OAuth access token refreshed a minute before it expires. Two
 * refreshes at once: the one that loses the compare-and-set (or whose refresh token was just rotated away) reads the winner's.
 */
export async function neonBearer(env: ProdlikeEnv, orgId: string): Promise<string> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const row = await env.DB.prepare("select token_enc, mode from org_prodlike where org_id = ?").bind(orgId).first<{ token_enc: string | null; mode: string }>();
    // Hosted: Dorks' own Neon organization, where this org's project lives (the org never holds that key, nor any other org's).
    if (row?.mode === "hosted") {
      if (!env.DORKS_NEON_API_KEY) throw new NotConnected("The hosted Verification is not configured on this server");
      return env.DORKS_NEON_API_KEY;
    }
    if (!row?.token_enc) throw new NotConnected("Neon is not connected");
    const t = await openToken(env, orgId, row.token_enc);
    if (t.method === "api_key") return t.apiKey;
    if (t.expiresAt > Date.now() + 60_000) return t.access;
    if (!t.refresh || !oauthConfigured(env)) throw new NotConnected("The Neon sign-in expired: connect Neon again");
    let next: NeonToken & { method: "oauth" };
    try {
      next = await tokenCall(env, { grant_type: "refresh_token", refresh_token: t.refresh });
    } catch (e) {
      if (attempt === 0) continue; // another Worker may have rotated it: read again
      throw new NotConnected(`The Neon sign-in could not be renewed (${e instanceof Error ? e.message : e}): connect Neon again`);
    }
    const enc = await sealToken(env, orgId, next);
    await env.DB.prepare("update org_prodlike set token_enc = ?, updated_at = ? where org_id = ? and token_enc = ?").bind(enc, Date.now(), orgId, row.token_enc).run();
    return next.access;
  }
  throw new NotConnected("The Neon sign-in could not be renewed: connect Neon again");
}

/** Revokes an OAuth refresh token at Neon (best effort) when the org disconnects. */
export async function revoke(env: ProdlikeEnv, orgId: string, enc: string) {
  const t = await openToken(env, orgId, enc).catch(() => null);
  if (t?.method !== "oauth" || !t.refresh || !oauthConfigured(env)) return;
  await fetch(`${oauthBase(env)}/oauth2/revoke`, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      authorization: `Basic ${btoa(`${encodeURIComponent(env.NEON_OAUTH_CLIENT_ID!)}:${encodeURIComponent(env.NEON_OAUTH_CLIENT_SECRET!)}`)}`,
    },
    body: new URLSearchParams({ token: t.refresh, token_type_hint: "refresh_token" }),
  }).catch(() => {});
}
