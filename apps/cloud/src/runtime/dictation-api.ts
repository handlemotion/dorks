// Dictation in the UI API (src/runtime/dictation.ts, docs/dictation.md), on Dorks' key where the workspace's plan includes it.
//
//   POST /v1/orgs/:orgId/api/dictation/session      {languages?, providers?}: a grant for one recording: the provider's
//                                                   short-lived token, never a key. `providers`: those the app can stream to
//                                                   (absent: Google only, an app from before ElevenLabs)
//   POST /v1/orgs/:orgId/api/dictation/session/end  {seconds}: a recording on the plan is over, after this many seconds of
//                                                   listening. It is logged, and nothing is stored
//
// What a recording runs on is part of GET settings (`dictation`, src/runtime/settings.ts).
import { Hono, type Context } from "hono";
import { createMiddleware } from "hono/factory";
import { session, type AppEnv } from "../session";
import { workspaceRole } from "../teams";
import { fail, rateLimit } from "../util";
import { DictationError, dictationGrant, dictationRecorded } from "./dictation";
import type { RuntimeEnv } from "./env";

export const dictationApi = new Hono<AppEnv>();
const renv = (c: Context<AppEnv>) => c.env as RuntimeEnv;

const member = createMiddleware<AppEnv>(async (c, next) => {
  if (!(await workspaceRole(c.env, c.req.param("orgId")!, c.get("userId")))) return fail(404, "not_found", "No such team");
  await next();
});

/** Recordings a member may start a minute: each one makes a token. */
const SESSIONS_A_MINUTE = 20;
// As the app's error codes (packages/shared errors.ts).
const AS: Record<DictationError["code"], [status: 412 | 429 | 502, code: string]> = {
  not_included: [412, "not_configured"],
  key_refused: [502, "failed"],
  limit: [429, "rate_limited"],
  provider: [502, "failed"],
};
const failed = (e: unknown) => {
  if (e instanceof DictationError) return fail(AS[e.code][0], AS[e.code][1], e.message);
  throw e;
};

const R = "/v1/orgs/:orgId/api/dictation";

dictationApi.post(R + "/session", session, member, async (c) => {
  const user = c.get("userId");
  if (!(await rateLimit(c.env.DB, "dictation:" + user, SESSIONS_A_MINUTE))) return fail(429, "rate_limited", "Too many recordings, try again in a minute");
  const body = (await c.req.json().catch(() => null)) as { languages?: unknown; providers?: unknown } | null;
  const languages = Array.isArray(body?.languages) ? body.languages.slice(0, 8) : [];
  const providers = Array.isArray(body?.providers) ? body.providers.slice(0, 8) : undefined;
  try {
    return c.json(await dictationGrant(renv(c), c.req.param("orgId")!, user, languages, undefined, undefined, providers), 200, { "cache-control": "no-store" });
  } catch (e) {
    return failed(e);
  }
});

// One report a recording, so no more of them a minute than recordings.
dictationApi.post(R + "/session/end", session, member, async (c) => {
  const user = c.get("userId");
  if (!(await rateLimit(c.env.DB, "dictation-end:" + user, SESSIONS_A_MINUTE))) return fail(429, "rate_limited", "Too many recordings, try again in a minute");
  const body = (await c.req.json().catch(() => null)) as { seconds?: unknown } | null;
  await dictationRecorded(renv(c), c.req.param("orgId")!, user, body?.seconds);
  return c.json({ ok: true });
});
