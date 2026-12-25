import { createMiddleware } from "hono/factory";
import { getAuth } from "./auth";
import { adoptOrphanMacs, ensurePersonalOrg } from "./personal-org";
import { AUTH_CACHE_MS, fail, roleCache, ttlCache } from "./util";

export type SessionUser = { id: string; name: string; email: string };
export type AppEnv = {
  Bindings: Env;
  Variables: { userId: string; user: SessionUser; activeOrgId: string | null; sessionId: string };
};

/** Users whose orphaned Macs this isolate has already adopted (see adoptOrphanMacs). */
const healed = new Set<string>();

type Resolved = { user: SessionUser; sessionId: string; activeOrgId: string; expiresAt: number };

/**
 * Sessions this isolate resolved, by token, for {@link AUTH_CACHE_MS}: Better Auth's lookup is two D1 round trips (session, then
 * user), and the app sends a burst of requests on every start and session open. An entry is never used past the session's own
 * expiry. Sign-out and revoked sessions clear it in this isolate (src/index.ts, src/profile.ts), other isolates within the TTL.
 */
export const sessionCache = ttlCache<Resolved>(AUTH_CACHE_MS);

/** Incremented on auth invalidation so an in-flight resolve cannot repopulate the cache with stale data. */
let authGen = 0;
const resolving = new Map<string, Promise<Resolved | null>>();

/** Drops what this isolate kept about sessions and roles, after a change to either. */
export function forgetAuth() {
  authGen++;
  sessionCache.clear();
  roleCache.clear();
}

async function resolve(env: Env, headers: Headers): Promise<Resolved | null> {
  const s = await getAuth(env).api.getSession({ headers });
  if (!s) return null;
  const userId = s.user.id;
  // Self-healing for what the pre-teams code wrote after migration 0003: Macs without an org (once per user per
  // isolate), and sessions without an active org (once per session: it is stored).
  if (!healed.has(userId)) {
    await adoptOrphanMacs(env, userId);
    if (healed.size > 10_000) healed.clear();
    healed.add(userId);
  }
  let activeOrgId = (s.session as { activeOrganizationId?: string | null }).activeOrganizationId ?? null;
  if (!activeOrgId) {
    activeOrgId = await ensurePersonalOrg(env, userId);
    await env.DB.prepare('update "session" set "activeOrganizationId" = ? where id = ? and "activeOrganizationId" is null').bind(activeOrgId, s.session.id).run();
  }
  const user = { id: userId, name: s.user.name, email: s.user.email };
  return { user, sessionId: s.session.id, activeOrgId, expiresAt: new Date(s.session.expiresAt).getTime() };
}

/** A Better Auth session, from `Authorization: Bearer <session token>` (or `?access_token=` for an EventSource). */
export const session = createMiddleware<AppEnv>(async (c, next) => {
  const headers = new Headers(c.req.raw.headers);
  const queryToken = c.req.query("access_token");
  if (queryToken && !headers.has("authorization")) headers.set("authorization", `Bearer ${queryToken}`);
  const token = headers.get("authorization") ?? "";
  let r = token ? sessionCache.get(token) : undefined;
  if (!r || r.expiresAt <= Date.now()) {
    const gen = authGen;
    let pending = token ? resolving.get(token) : undefined;
    if (!pending) {
      pending = resolve(c.env, headers);
      if (token) {
        resolving.set(token, pending);
        void pending.finally(() => {
          if (resolving.get(token) === pending) resolving.delete(token);
        });
      }
    }
    r = (await pending) ?? undefined;
    if (!r) {
      if (token) sessionCache.delete(token);
      return fail(401, "forbidden", "Sign in first");
    }
    if (token && authGen === gen) sessionCache.set(token, r);
  }
  c.set("userId", r.user.id);
  c.set("user", r.user);
  c.set("activeOrgId", r.activeOrgId);
  c.set("sessionId", r.sessionId);
  await next();
});
