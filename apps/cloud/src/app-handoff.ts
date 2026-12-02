// The desktop app's sign-in handoff: no sign-in UI in the app. The desktop opens
// https://dorks.build/login?next=/onboarding&app=1&state=<nonce from its local server>; once the browser is signed in (and onboarded)
// the site calls POST /v1/app-handoff {state} with the browser's session and redirects to dorks://auth?code=<code>&state=<state>.
// The app's local server checks the state, then POST /v1/app-handoff/redeem {code, state} -> {token}: a new Better Auth session of
// that user, used as a bearer token (stored encrypted, as cloud_session_enc).
//
// A code is 32 random bytes, kept here only as its SHA-256, bound to the user and the state, valid 60 s and used once: any redeem of
// a live code burns it, whatever the state, so a code that leaked with the wrong state cannot be retried. Better Auth's
// one-time-token plugin was not used: it hands out the browser's own session (the app should get its own, revocable apart) and
// binds no state.
import { Hono, type Context } from "hono";
import { getAuth } from "./auth";
import { session, type AppEnv } from "./session";
import { fail, newToken, rateLimit, sha256 } from "./util";

export const HANDOFF_TTL_MS = 60_000;
const REDEEM_LIMIT = 20; // per IP per minute
const ISSUE_LIMIT = 20; // per user per minute
/** The local server's nonce: URL-safe, 16 to 256 characters. */
export const STATE = /^[A-Za-z0-9_-]{16,256}$/;

export const appHandoff = new Hono<AppEnv>();

const readJson = async (c: Context<AppEnv>) => ((await c.req.json().catch(() => null)) ?? {}) as { state?: unknown; code?: unknown };

/** {state} -> {code, expiresAt}: for the signed-in user (dorks.build's cookie, or a bearer token). */
appHandoff.post("/v1/app-handoff", session, async (c) => {
  const { state } = await readJson(c);
  if (typeof state !== "string" || !STATE.test(state)) return fail(400, "invalid", "state must be 16 to 256 characters of A-Z a-z 0-9 _ -");
  const userId = c.get("userId");
  if (!(await rateLimit(c.env.DB, `handoff:${userId}`, ISSUE_LIMIT))) return fail(429, "limit", "Too many attempts, try again in a minute");
  const code = newToken();
  const now = Date.now();
  await c.env.DB.batch([
    c.env.DB.prepare("delete from app_handoffs where expires_at < ?").bind(now - 3600_000),
    c.env.DB.prepare("insert into app_handoffs (code_hash, user_id, state, created_at, expires_at) values (?, ?, ?, ?, ?)").bind(await sha256(code), userId, state, now, now + HANDOFF_TTL_MS),
  ]);
  c.header("Cache-Control", "no-store");
  return c.json({ code, expiresAt: now + HANDOFF_TTL_MS });
});

/** {code, state} -> {token}: a new session of the code's user. Refused alike (forbidden) when unknown, used, expired or the state differs. */
appHandoff.post("/v1/app-handoff/redeem", async (c) => {
  if (!(await rateLimit(c.env.DB, `handoff-redeem:${c.req.header("cf-connecting-ip") ?? "unknown"}`, REDEEM_LIMIT))) return fail(429, "limit", "Too many attempts, try again in a minute");
  const { code, state } = await readJson(c);
  if (typeof code !== "string" || !code || code.length > 100 || typeof state !== "string" || !STATE.test(state)) return fail(400, "invalid", "code and state are required");
  const now = Date.now();
  // Burned by the first redeem, right or wrong: one statement, so two racing redeems cannot both get it.
  const row = await c.env.DB.prepare("update app_handoffs set used_at = ? where code_hash = ? and used_at is null and expires_at > ? returning user_id, state")
    .bind(now, await sha256(code), now)
    .first<{ user_id: string; state: string }>();
  if (!row || row.state !== state) return fail(403, "forbidden", "This sign-in link has expired or was already used. Sign in again from the app.");
  const ctx = await getAuth(c.env).$context;
  const s = await ctx.internalAdapter.createSession(row.user_id);
  if (!s) return fail(500, "internal", "Could not start a session");
  c.header("Cache-Control", "no-store");
  return c.json({ token: s.token, expiresAt: new Date(s.expiresAt).getTime() });
});
