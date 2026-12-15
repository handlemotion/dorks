// Dorks Teams' connection to the team's own Boat account: "Sign in with Boat" (https://docs.boat.dev/oauth-apps), a confidential
// OAuth client with PKCE. One button (Connect Boat) sends an owner or admin to Boat, where they choose what Dorks may reach; the
// callback seals the tokens as the org secret BOAT_OAUTH, which never leaves the Worker. A pasted API key (BOAT_API_KEY) still works
// as the fallback; once Boat is connected the sign-in wins.
//
// Boat rotates the refresh token on every refresh, and a refresh token reused more than a minute later disconnects Dorks from the
// account (and two refreshes at once count as a reuse), so only the Worker holding the org's lease (boat_oauth_refresh) refreshes; the
// others keep using the current token while it lasts, or wait for the new one. A refresh must never lose Boat's answer: it runs
// detached from the request that needed it (a client that hangs up cancels the request and its pending fetches, which is how a rotated
// token used to go missing and the next refresh, minutes later, ended the grant), it marks what it sent before sending it, stores the new
// tokens before anything else, and a refresh whose answer was lost anyway is repeated with the same token inside Boat's grace minute.
// Only Boat's own invalid_grant disconnects; any other failure keeps the sign-in, backs off and is shown in Settings.
import { waitUntil } from "cloudflare:workers";
import { webOrigins } from "../auth";
import { noticeBoatRevoked } from "./boatNotice";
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
  /** DEV=1 only: the first pause between tries of one refresh, instead of a second (tests). */
  BOAT_OAUTH_RETRY_MS?: string;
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
/** How long one refresh may hold the org's lease (extended before each try), and how long a caller waits for someone else's. */
const LEASE_MS = 20_000;
const WAIT_MS = 30_000;
/** One call to Boat's token endpoint. */
const CALL_MS = 8_000;
/**
 * Boat answers the same refresh token again for a minute ("a lost refresh response can be retried by repeating the same request within
 * one minute", docs.boat.dev/oauth-apps); after that a reuse ends the grant. Tries of one refresh stop starting this long after the first.
 */
const GRACE_MS = 45_000;
/** After a refresh failed for a reason that is not Boat refusing the grant: wait this long, doubling, at most MAX_BACKOFF_MS. */
const BACKOFF_MS = 30_000;
const MAX_BACKOFF_MS = 10 * 60_000;
const earlyMs = (env: BoatAuthEnv) => (env.DEV === "1" && Number(env.BOAT_OAUTH_EARLY_MS)) || EARLY_MS;
const retryMs = (env: BoatAuthEnv) => (env.DEV === "1" && Number(env.BOAT_OAUTH_RETRY_MS)) || 1000;
/** Tries of one refresh, all inside GRACE_MS. */
const TRIES = 4;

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
    /** No clear answer from Boat (a timeout, a network error, a bare 5xx): it may have rotated the token, so the try is repeated. */
    readonly unanswered = false,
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

/**
 * Boat's token endpoint. Only Boat's own `invalid_grant` ("the code or the refresh token is wrong, expired, used or revoked") is
 * boat_revoked; any other answer, a 5xx, a timeout or a network error is boat_error, which says exactly what Boat answered.
 */
export async function tokenCall(env: BoatAuthEnv, body: Record<string, string>): Promise<Omit<BoatToken, "connectedBy">> {
  let res: Response;
  try {
    res = await fetch(`${issuer(env)}/token`, {
      method: "POST",
      signal: AbortSignal.timeout(CALL_MS),
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json", authorization: basic(env) },
      body: new URLSearchParams(body),
    });
  } catch (e) {
    const timedOut = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
    throw new BoatAuthError(502, "boat_error", timedOut ? `Boat did not answer within ${CALL_MS / 1000} s` : `Boat could not be reached (${e instanceof Error ? e.message : String(e)})`, true);
  }
  const text = await res.text().catch(() => "");
  let j: { access_token?: string; refresh_token?: string; expires_in?: number; scope?: string; error?: string; error_description?: string } | null = null;
  try {
    j = JSON.parse(text);
  } catch {}
  if (res.ok && j?.access_token && j.refresh_token) return { access: j.access_token, refresh: j.refresh_token, expiresAt: Date.now() + (j.expires_in ?? 3600) * 1000, scope: j.scope ?? "" };
  const why = [`HTTP ${res.status}`, j?.error, j?.error_description ?? (j ? null : text.slice(0, 200) || null)].filter(Boolean).join(": ");
  if (j?.error === "invalid_grant") throw new BoatAuthError(401, "boat_revoked", `Boat refused Dorks' sign-in (${why}): connect Boat again`);
  // A 5xx without Boat's own error body may come from in front of Boat, after it rotated the token: treated like no answer.
  throw new BoatAuthError(res.status === 429 || res.status >= 500 ? 503 : 502, "boat_error", `Boat sign-in: ${why}`, res.status >= 500 && !j?.error);
}

/** Each org authorizes its own grant, even when the Boat account is also used by another org. A pasted key stays as the fallback. */
export async function connectWithCode(env: BoatAuthEnv, orgId: string, userId: string, code: string, verifier: string, requestUrl: string) {
  const t = await tokenCall(env, { grant_type: "authorization_code", code, redirect_uri: callbackUri(env, requestUrl), code_verifier: verifier });
  await setSecret(env, orgId, BOAT_OAUTH, JSON.stringify({ ...t, connectedBy: userId } satisfies BoatToken), userId);
  // Any other sign-in this org started is moot now, and so is what the last grant left behind.
  await env.DB.batch([env.DB.prepare("delete from boat_oauth_states where org_id = ?").bind(orgId), clearStatus(env, orgId)]);
}

/** Whether the org is connected through Boat's sign-in (not whether the token still works). */
export const hasBoatOAuth = async (env: BoatAuthEnv, orgId: string) => !!(await getSecretRow(env, orgId, BOAT_OAUTH));
/** Boat's sign-in or a pasted key: what a cloud session or build needs before it starts. */
export const boatConnected = async (env: BoatAuthEnv, orgId: string) => (await hasBoatOAuth(env, orgId)) || !!(await getSecretRow(env, orgId, "BOAT_API_KEY"));

interface RefreshRow {
  holder: string;
  until: number;
  attempt_hash: string | null;
  attempt_at: number | null;
  failures: number;
  retry_at: number | null;
  last_error: string | null;
  last_error_at: number | null;
  revoked_reason: string | null;
  revoked_at: number | null;
}
const refreshRow = (env: BoatAuthEnv, orgId: string) => env.DB.prepare("select * from boat_oauth_refresh where org_id = ?").bind(orgId).first<RefreshRow>();
const clearStatus = (env: BoatAuthEnv, orgId: string) =>
  env.DB.prepare(
    "update boat_oauth_refresh set attempt_hash = null, attempt_at = null, failures = 0, retry_at = null, last_error = null, last_error_at = null, revoked_reason = null, revoked_at = null where org_id = ?",
  ).bind(orgId);

/** What Settings shows next to Boat: the last refresh that failed (kept connected) and, once Boat refused the grant, why and when. */
export async function boatAuthStatus(env: BoatAuthEnv, orgId: string) {
  const r = await refreshRow(env, orgId).catch(() => null);
  return {
    lastFailure: r?.last_error && r.last_error_at ? { at: r.last_error_at, reason: r.last_error } : null,
    revoked: r?.revoked_reason && r.revoked_at ? { at: r.revoked_at, reason: r.revoked_reason } : null,
  };
}

const sha256 = async (s: string) => b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))));

/**
 * A bearer for Boat's API on the team's own account: the sign-in's access token (refreshed a few minutes before it expires), else
 * the pasted BOAT_API_KEY. Undefined when the team has connected neither. A sign-in Boat no longer honours (invalid_grant) is dropped,
 * so the settings offer Connect Boat again (and a pasted key, if any, takes over); any other failure keeps it.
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
    const lease = await takeLease(env, orgId, holder);
    if (lease === "backoff") {
      // The last refresh failed without Boat refusing the grant: the current token while it lasts, else say why, and try again later.
      if (t.expiresAt > Date.now()) return t.access;
      const r = await refreshRow(env, orgId);
      throw new BoatAuthError(503, "boat_unavailable", `Boat's sign-in could not be renewed (${r?.last_error ?? "unknown"}); Dorks tries again shortly`);
    }
    if (lease === "taken") {
      // Detached from this request: if the caller hangs up, the refresh still stores Boat's answer and lets the lease go.
      const job = (async () => {
        try {
          return await refresh(env, orgId, row.enc, holder);
        } finally {
          await env.DB.prepare("update boat_oauth_refresh set until = 0 where org_id = ? and holder = ?").bind(orgId, holder).run();
        }
      })();
      waitUntil(job.catch(() => {}));
      return await job;
    }
    // Another Worker is refreshing. Boat retires the current access token the moment it refreshes, so wait for the new one.
    if (Date.now() > deadline) throw new BoatAuthError(503, "boat_busy", "Boat's sign-in is being renewed: try again in a moment");
    await new Promise((r) => setTimeout(r, 400));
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

/**
 * Takes the org's refresh lease when nobody holds it (or the holder's ran out): "taken", "held" by someone else, or "backoff" while
 * the last failure's wait runs. A refresh whose answer was lost (attempt_hash set) is retried at once, whatever the backoff.
 */
async function takeLease(env: BoatAuthEnv, orgId: string, holder: string): Promise<"taken" | "held" | "backoff"> {
  const now = Date.now();
  const r = await env.DB.prepare(
    "insert into boat_oauth_refresh (org_id, holder, until) values (?, ?, ?) on conflict (org_id) do update set holder = excluded.holder, until = excluded.until where boat_oauth_refresh.until < ? and (boat_oauth_refresh.retry_at is null or boat_oauth_refresh.retry_at <= ? or boat_oauth_refresh.attempt_hash is not null) returning holder",
  )
    .bind(orgId, holder, now + LEASE_MS, now, now)
    .first<{ holder: string }>();
  if (r?.holder === holder) return "taken";
  const cur = await refreshRow(env, orgId);
  return cur && cur.until < now && cur.retry_at && cur.retry_at > now && !cur.attempt_hash ? "backoff" : "held";
}

/** Holding the lease: refreshes, unless a refresh that finished just before the lease was taken already replaced the row. */
async function refresh(env: BoatAuthEnv, orgId: string, seenEnc: string, holder: string): Promise<string | undefined> {
  const row = await getSecretRow(env, orgId, BOAT_OAUTH);
  if (!row) return (await getSecretRow(env, orgId, "BOAT_API_KEY"))?.value;
  const t = JSON.parse(row.value) as BoatToken;
  if (row.enc !== seenEnc && t.expiresAt > Date.now() + earlyMs(env)) return t.access;
  const hash = await sha256(t.refresh);
  const prev = await refreshRow(env, orgId);
  let first = Date.now();
  if (prev?.attempt_hash === hash && prev.attempt_at) {
    // The last refresh sent this very token and its answer never got stored: send the same request again, as Boat allows for a minute.
    first = prev.attempt_at;
    console.warn(`boat oauth ${orgId.slice(0, 8)}: repeating a refresh whose answer was lost, sent ${Math.round((Date.now() - first) / 1000)} s ago`);
  } else {
    // Written before Boat is asked, so a refresh that dies waiting for the answer is repeated with the same token, not forgotten.
    await env.DB.prepare("update boat_oauth_refresh set attempt_hash = ?, attempt_at = ? where org_id = ? and holder = ?").bind(hash, first, orgId, holder).run();
  }
  let next: Omit<BoatToken, "connectedBy"> | undefined;
  let failure: BoatAuthError | undefined;
  for (let i = 0; ; i++) {
    try {
      next = await tokenCall(env, { grant_type: "refresh_token", refresh_token: t.refresh });
      break;
    } catch (e) {
      failure = e instanceof BoatAuthError ? e : new BoatAuthError(502, "boat_error", `Boat sign-in: ${e instanceof Error ? e.message : String(e)}`, true);
      if (failure.code === "boat_revoked") break;
      console.warn(`boat oauth ${orgId.slice(0, 8)}: refresh try ${i + 1} failed: ${failure.message}`);
      // A clear 4xx (invalid_client, invalid_request) will not change in a second: back off instead. No answer, a 5xx or a 429: try
      // again, but only inside Boat's grace minute, since a later repeat of the same token would end the grant itself.
      if (!failure.unanswered && failure.status !== 503) break;
      const pause = retryMs(env) * 2 ** i;
      if (i + 1 >= TRIES || Date.now() + pause + CALL_MS - first > GRACE_MS) break;
      await new Promise((r) => setTimeout(r, pause));
      const { meta } = await env.DB.prepare("update boat_oauth_refresh set until = ? where org_id = ? and holder = ?")
        .bind(Date.now() + LEASE_MS, orgId, holder)
        .run();
      if (!meta.changes) break; // the lease is someone else's now
    }
  }
  if (next) {
    // Boat's answer is stored before anything else, then the refresh in flight is cleared.
    await storeRefreshed(env, orgId, row, t, next);
    await env.DB.prepare("update boat_oauth_refresh set attempt_hash = null, attempt_at = null, failures = 0, retry_at = null, last_error = null, last_error_at = null where org_id = ?")
      .bind(orgId)
      .run();
    return next.access;
  }
  const e = failure!;
  const now = Date.now();
  if (e.code === "boat_revoked") {
    // Boat itself says the grant is gone (disconnected on Boat, or a refresh token it saw twice): only connecting again helps.
    const { meta } = await env.DB.prepare("delete from org_secrets where org_id = ? and name = ? and value_enc = ?").bind(orgId, BOAT_OAUTH, row.enc).run();
    // A sign-in that changed meanwhile (connected again) is not the one Boat refused.
    if (!meta.changes) {
      const now = await getSecretRow(env, orgId, BOAT_OAUTH);
      return now ? (JSON.parse(now.value) as BoatToken).access : (await getSecretRow(env, orgId, "BOAT_API_KEY"))?.value;
    }
    await env.DB.prepare(
      "update boat_oauth_refresh set attempt_hash = null, attempt_at = null, failures = 0, retry_at = null, last_error = ?, last_error_at = ?, revoked_reason = ?, revoked_at = ? where org_id = ?",
    )
      .bind(e.message, now, e.message, now, orgId)
      .run();
    console.error(`boat oauth ${orgId.slice(0, 8)}: refresh refused, disconnected: ${e.message}`);
    await noticeBoatRevoked(env, orgId, e.message, t.connectedBy).catch((err) => console.error("boat oauth notice", err instanceof Error ? err.message : err));
    return (await getSecretRow(env, orgId, "BOAT_API_KEY"))?.value;
  }
  // Anything else keeps the sign-in: back off, keep the current token while it lasts, and say what Boat answered.
  const failures = (prev?.failures ?? 0) + 1;
  const wait = Math.min(MAX_BACKOFF_MS, BACKOFF_MS * 2 ** (failures - 1));
  // Boat answered (it did not rotate the token), or the grace minute is over: nothing in flight to repeat any more. Otherwise the
  // marker stays, so the next caller (or the cron) repeats the same request while Boat still answers it.
  const lost = !e.unanswered || now - first > GRACE_MS;
  await env.DB.prepare(`update boat_oauth_refresh set failures = ?, retry_at = ?, last_error = ?, last_error_at = ?${lost ? ", attempt_hash = null, attempt_at = null" : ""} where org_id = ?`)
    .bind(failures, now + wait, e.message, now, orgId)
    .run();
  console.error(`boat oauth ${orgId.slice(0, 8)}: refresh failed (${failures} in a row), kept connected, next try in ${wait / 1000} s: ${e.message}`);
  if (t.expiresAt > Date.now()) return t.access;
  throw new BoatAuthError(503, "boat_unavailable", `Boat's sign-in could not be renewed (${e.message}); Dorks tries again shortly`);
}

/**
 * Stores a refresh's new tokens. The compare-and-set loses only to a new sign-in (the row then holds another grant, which wins) or
 * to the row being sealed again with the same tokens, in which case the new tokens are written over it: dropping them would leave a
 * refresh token Boat has already retired.
 */
async function storeRefreshed(env: BoatAuthEnv, orgId: string, row: { enc: string }, t: BoatToken, next: Omit<BoatToken, "connectedBy">) {
  const value = JSON.stringify({ ...next, connectedBy: t.connectedBy } satisfies BoatToken);
  if (await replaceSecret(env, orgId, BOAT_OAUTH, value, row.enc)) return;
  const cur = await getSecretRow(env, orgId, BOAT_OAUTH);
  if (cur && (JSON.parse(cur.value) as BoatToken).refresh === t.refresh && (await replaceSecret(env, orgId, BOAT_OAUTH, value, cur.enc))) return;
  console.warn(`boat oauth ${orgId.slice(0, 8)}: refreshed tokens dropped, the sign-in changed meanwhile`);
}

/**
 * The cron's sweep: a refresh whose holder died before storing Boat's answer, with nobody asking for a token since, is repeated while
 * Boat's grace minute lasts.
 */
export async function sweepBoatRefreshes(env: BoatAuthEnv) {
  if (!oauthConfigured(env)) return;
  const now = Date.now();
  const { results } = await env.DB.prepare("select org_id from boat_oauth_refresh where attempt_hash is not null and until < ? and attempt_at > ?")
    .bind(now, now - GRACE_MS)
    .all<{ org_id: string }>();
  await Promise.all(results.map((r) => teamBoatKey(env, r.org_id).catch((e) => console.error(`boat oauth ${r.org_id.slice(0, 8)}: sweep`, e instanceof Error ? e.message : e))));
}

/** Disconnects: revokes the refresh token at Boat (best effort) and forgets it. A pasted key is not touched. */
export async function disconnectBoat(env: BoatAuthEnv, orgId: string) {
  const row = await getSecretRow(env, orgId, BOAT_OAUTH);
  await env.DB.batch([env.DB.prepare("delete from boat_oauth_states where org_id = ?").bind(orgId), clearStatus(env, orgId)]);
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
