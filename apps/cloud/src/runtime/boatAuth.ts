// Dorks Teams' connection to the team's own Boat account: "Sign in with Boat" (https://docs.boat.dev/oauth-apps), a confidential
// OAuth client with PKCE. One button (Connect Boat) sends an owner or admin to Boat, where they choose what Dorks may reach; the
// callback seals the tokens as the org secret BOAT_OAUTH, which never leaves the Worker. A pasted API key (BOAT_API_KEY) still works
// as the fallback; once Boat is connected the sign-in wins.
//
// Boat rotates the refresh token on every refresh, and a refresh token reused more than a minute later disconnects Dorks from the
// account (and two refreshes at once count as a reuse), so only the Worker holding the org's lease (boat_oauth_refresh) refreshes; the
// others keep using the current token while it lasts, or wait for the new one.
import { webOrigins } from "../auth";
import type { RuntimeEnv } from "./env";
import { deleteSecret, getSecretRow, replaceSecret, setSecret } from "./secrets";

export type BoatAuthEnv = RuntimeEnv & {
  /** The "Dorks" OAuth app on Boat (boat app create): the id is a var, the secret a Worker secret. */
  BOAT_OAUTH_CLIENT_ID?: string;
  BOAT_OAUTH_CLIENT_SECRET?: string;
  /** Boat's OAuth server; a stand-in for tests (DEV=1). */
  BOAT_OAUTH_URL?: string;
  /** DEV=1 only: refresh this many ms before expiry instead of five minutes (3600000 refreshes on every call, for an e2e). */
  BOAT_OAUTH_EARLY_MS?: string;
};

export const BOAT_OAUTH = "BOAT_OAUTH";
export const BOAT_OAUTH_ISSUER = "https://boat.dev/api/boat/oauth2";
export const CALLBACK_PATH = "/v1/boat/callback";
/**
 * What the runtime does on the team's account: sandboxes (create from the base snapshot, resume, stop, delete), the bridge's
 * install and files (exec, file.*), its hosted port and the live desktop, and build images (snapshots).
 */
export const BOAT_SCOPES = [
  "account.read",
  "sandbox.read",
  "sandbox.create",
  "sandbox.resume",
  "sandbox.fork",
  "sandbox.update",
  "sandbox.stop",
  "sandbox.delete",
  "exec",
  "file.read",
  "file.write",
  "host",
  "desktop",
  "snapshot.read",
  "snapshot.write",
  "environment.read",
];
const STATE_TTL_MS = 15 * 60_000;
/** Refreshed this long before Boat's hour is up, so a box job never starts with a token about to expire. */
const EARLY_MS = 5 * 60_000;
/** How long one refresh may hold the org's lease, and how long a caller waits for someone else's. */
const LEASE_MS = 15_000;
const WAIT_MS = 20_000;
const earlyMs = (env: BoatAuthEnv) => (env.DEV === "1" && Number(env.BOAT_OAUTH_EARLY_MS)) || EARLY_MS;

export interface BoatToken {
  access: string;
  refresh: string;
  expiresAt: number;
  scope: string;
  connectedBy: string | null;
}

export class BoatAuthError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export const oauthConfigured = (env: BoatAuthEnv) => !!(env.BOAT_OAUTH_CLIENT_ID && env.BOAT_OAUTH_CLIENT_SECRET);
const issuer = (env: BoatAuthEnv) => ((env.DEV === "1" && env.BOAT_OAUTH_URL) || BOAT_OAUTH_ISSUER).replace(/\/$/, "");
export const callbackUri = (env: BoatAuthEnv, requestUrl: string) => `${new URL(env.BETTER_AUTH_URL || requestUrl).origin}${CALLBACK_PATH}`;

const b64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
const random = (n = 32) => b64url(crypto.getRandomValues(new Uint8Array(n)));

/**
 * Where the owner goes once Boat is connected: the desktop app (dorks://settings), the app on this computer (http://127.0.0.1 or
 * localhost, any port), or one of the web origins the Worker trusts (the site's onboarding). Anything else is dropped.
 */
export function safeReturnTo(env: BoatAuthEnv, raw: unknown): string | null {
  if (typeof raw !== "string" || !raw || raw.length > 1024) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol === "dorks:") return url.host === "settings" ? url.href : null;
  if (url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost")) return url.href;
  return webOrigins(env as never as Env).includes(url.origin) ? url.href : null;
}

/** Boat's authorize URL for this org and member; the verifier waits in D1 (boat_oauth_states) for the callback. */
export async function authorizeUrl(env: BoatAuthEnv, orgId: string, userId: string, requestUrl: string, returnTo: string | null): Promise<{ url: string; expiresAt: number }> {
  if (!oauthConfigured(env)) throw new BoatAuthError(503, "not_configured", "Boat sign-in is not available on this server yet: add a Boat API key instead");
  const state = random();
  const verifier = random(48);
  const challenge = b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
  const now = Date.now();
  const expiresAt = now + STATE_TTL_MS;
  await env.DB.batch([
    env.DB.prepare("delete from boat_oauth_states where expires_at < ?").bind(now),
    env.DB.prepare("insert into boat_oauth_states (state, org_id, user_id, verifier, return_to, expires_at) values (?, ?, ?, ?, ?, ?)").bind(state, orgId, userId, verifier, returnTo, expiresAt),
  ]);
  const u = new URL(`${issuer(env)}/authorize`);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("client_id", env.BOAT_OAUTH_CLIENT_ID!);
  u.searchParams.set("redirect_uri", callbackUri(env, requestUrl));
  u.searchParams.set("scope", BOAT_SCOPES.join(" "));
  u.searchParams.set("state", state);
  u.searchParams.set("code_challenge", challenge);
  u.searchParams.set("code_challenge_method", "S256");
  return { url: u.href, expiresAt };
}

/** The state of a callback, used once: who started it and where they go back to. */
export async function takeState(env: BoatAuthEnv, state: string) {
  const r = await env.DB.prepare("delete from boat_oauth_states where state = ? returning org_id, user_id, verifier, return_to, expires_at")
    .bind(state)
    .first<{ org_id: string; user_id: string; verifier: string; return_to: string | null; expires_at: number }>();
  return r && r.expires_at > Date.now() ? r : null;
}

const basic = (env: BoatAuthEnv) => `Basic ${btoa(`${encodeURIComponent(env.BOAT_OAUTH_CLIENT_ID!)}:${encodeURIComponent(env.BOAT_OAUTH_CLIENT_SECRET!)}`)}`;

/** Boat's token endpoint. `revoked`: Boat refused the grant itself (invalid_grant), so connecting again is the only way back. */
async function tokenCall(env: BoatAuthEnv, body: Record<string, string>): Promise<Omit<BoatToken, "connectedBy">> {
  const res = await fetch(`${issuer(env)}/token`, {
    method: "POST",
    signal: AbortSignal.timeout(10_000),
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json", authorization: basic(env) },
    body: new URLSearchParams(body),
  });
  const j = (await res.json().catch(() => null)) as { access_token?: string; refresh_token?: string; expires_in?: number; scope?: string; error?: string; error_description?: string } | null;
  if (!res.ok || !j?.access_token || !j.refresh_token) {
    const why = j?.error_description ?? j?.error ?? `Boat answered ${res.status}`;
    if (j?.error === "invalid_grant" || res.status === 400 || res.status === 401) throw new BoatAuthError(401, "boat_revoked", `Boat refused Dorks' sign-in (${why}): connect Boat again`);
    throw new BoatAuthError(502, "boat_error", `Boat sign-in: ${why}`);
  }
  return { access: j.access_token, refresh: j.refresh_token, expiresAt: Date.now() + (j.expires_in ?? 3600) * 1000, scope: j.scope ?? "" };
}

/** Each org authorizes its own grant, even when the Boat account is also used by another org. A pasted key stays as the fallback. */
export async function connectWithCode(env: BoatAuthEnv, orgId: string, userId: string, code: string, verifier: string, requestUrl: string) {
  const t = await tokenCall(env, { grant_type: "authorization_code", code, redirect_uri: callbackUri(env, requestUrl), code_verifier: verifier });
  await setSecret(env, orgId, BOAT_OAUTH, JSON.stringify({ ...t, connectedBy: userId } satisfies BoatToken), userId);
  // Any other sign-in this org started is moot now.
  await env.DB.prepare("delete from boat_oauth_states where org_id = ?").bind(orgId).run();
}

/** Whether the org is connected through Boat's sign-in (not whether the token still works). */
export const hasBoatOAuth = async (env: BoatAuthEnv, orgId: string) => !!(await getSecretRow(env, orgId, BOAT_OAUTH));
/** Boat's sign-in or a pasted key: what a cloud session or build needs before it starts. */
export const boatConnected = async (env: BoatAuthEnv, orgId: string) => (await hasBoatOAuth(env, orgId)) || !!(await getSecretRow(env, orgId, "BOAT_API_KEY"));

/**
 * A bearer for Boat's API on the team's own account: the sign-in's access token (refreshed a few minutes before it expires), else
 * the pasted BOAT_API_KEY. Undefined when the team has connected neither. A sign-in Boat no longer honours is dropped, so the
 * settings offer Connect Boat again (and a pasted key, if any, takes over).
 */
export async function teamBoatKey(env: BoatAuthEnv, orgId: string): Promise<string | undefined> {
  const deadline = Date.now() + WAIT_MS;
  for (;;) {
    const row = await getSecretRow(env, orgId, BOAT_OAUTH);
    if (!row) return (await getSecretRow(env, orgId, "BOAT_API_KEY"))?.value;
    const t = JSON.parse(row.value) as BoatToken;
    if (t.expiresAt > Date.now() + earlyMs(env)) return t.access;
    if (!oauthConfigured(env)) return t.expiresAt > Date.now() ? t.access : (await getSecretRow(env, orgId, "BOAT_API_KEY"))?.value;
    const holder = crypto.randomUUID();
    if (await takeLease(env, orgId, holder)) {
      try {
        return await refresh(env, orgId, row.enc);
      } finally {
        await env.DB.prepare("delete from boat_oauth_refresh where org_id = ? and holder = ?").bind(orgId, holder).run();
      }
    }
    // Another Worker is refreshing. Boat retires the current access token the moment it refreshes, so wait for the new one.
    if (Date.now() > deadline) throw new BoatAuthError(503, "boat_busy", "Boat's sign-in is being renewed: try again in a moment");
    await new Promise((r) => setTimeout(r, 250));
  }
}

/**
 * The driver's fetch for a team on Boat's sign-in: every request carries a current access token, so a box job or a build that runs
 * past a refresh (or past the hour) keeps working. Undefined for a pasted key, which does not change.
 */
export async function teamBoatFetch(env: BoatAuthEnv, orgId: string, base: typeof fetch = fetch): Promise<typeof fetch | undefined> {
  if (!(await hasBoatOAuth(env, orgId))) return undefined;
  return async (input, init) => {
    const key = await teamBoatKey(env, orgId);
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    if (key) headers.set("authorization", `Bearer ${key}`);
    return base(input, { ...init, headers });
  };
}

/** Takes the org's refresh lease when nobody holds it (or the holder's ran out). */
async function takeLease(env: BoatAuthEnv, orgId: string, holder: string) {
  const now = Date.now();
  const r = await env.DB.prepare(
    "insert into boat_oauth_refresh (org_id, holder, until) values (?, ?, ?) on conflict (org_id) do update set holder = excluded.holder, until = excluded.until where boat_oauth_refresh.until < ? returning holder",
  )
    .bind(orgId, holder, now + LEASE_MS, now)
    .first<{ holder: string }>();
  return r?.holder === holder;
}

/** Holding the lease: refreshes, unless a refresh that finished just before the lease was taken already replaced the row. */
async function refresh(env: BoatAuthEnv, orgId: string, seenEnc: string): Promise<string | undefined> {
  const row = await getSecretRow(env, orgId, BOAT_OAUTH);
  if (!row) return (await getSecretRow(env, orgId, "BOAT_API_KEY"))?.value;
  const t = JSON.parse(row.value) as BoatToken;
  if (row.enc !== seenEnc && t.expiresAt > Date.now() + earlyMs(env)) return t.access;
  let next: Omit<BoatToken, "connectedBy">;
  try {
    next = await tokenCall(env, { grant_type: "refresh_token", refresh_token: t.refresh });
  } catch (e) {
    if (e instanceof BoatAuthError && e.code === "boat_revoked") {
      // Only the lease holder refreshes, so this is Boat's answer about the grant itself (disconnected on Boat, or expired).
      await env.DB.prepare("delete from org_secrets where org_id = ? and name = ? and value_enc = ?").bind(orgId, BOAT_OAUTH, row.enc).run();
      console.error(`boat oauth ${orgId.slice(0, 8)}: refresh refused, disconnected`);
      return (await getSecretRow(env, orgId, "BOAT_API_KEY"))?.value;
    }
    if (t.expiresAt > Date.now()) return t.access; // Boat is down: the current token while it lasts
    throw e;
  }
  // A reconnect meanwhile (a new sign-in) wins over this refresh.
  await replaceSecret(env, orgId, BOAT_OAUTH, JSON.stringify({ ...next, connectedBy: t.connectedBy } satisfies BoatToken), row.enc);
  return next.access;
}

/** Disconnects: revokes the refresh token at Boat (best effort) and forgets it. A pasted key is not touched. */
export async function disconnectBoat(env: BoatAuthEnv, orgId: string) {
  const row = await getSecretRow(env, orgId, BOAT_OAUTH);
  await env.DB.prepare("delete from boat_oauth_states where org_id = ?").bind(orgId).run();
  if (!row) return;
  await deleteSecret(env, orgId, BOAT_OAUTH);
  if (!oauthConfigured(env)) return;
  const t = JSON.parse(row.value) as BoatToken;
  await fetch(`${issuer(env)}/revoke`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", authorization: basic(env) },
    body: new URLSearchParams({ token: t.refresh, token_type_hint: "refresh_token" }),
  }).catch(() => {});
}
