// Dictation in the UI API (src/runtime/dictation.ts, docs/dictation.md). The key is the member's own, the same in every workspace.
//
//   PUT  /v1/orgs/:orgId/api/dictation/key      {key, provider?}: saves the member's key once the provider takes it ("" forgets it);
//                                               answers {provider, connected}
//   POST /v1/orgs/:orgId/api/dictation/session  {languages?}: a grant for one recording: the provider's short-lived token, never the key
//
// Whether a key is saved is part of GET settings (`dictation`, src/runtime/settings.ts).
import { Hono, type Context } from "hono";
import { createMiddleware } from "hono/factory";
import { DICTATION_PROVIDERS, isDictationProvider } from "@dorks/shared/dictation";
import { session, type AppEnv } from "../session";
import { workspaceRole } from "../teams";
import { fail, rateLimit } from "../util";
import { DictationError, dictationGrant, dictationSettings, forgetDictationKey, saveDictationKey } from "./dictation";
import type { RuntimeEnv } from "./env";
import { SecretsUnavailable } from "./secrets";

export const dictationApi = new Hono<AppEnv>();
const renv = (c: Context<AppEnv>) => c.env as RuntimeEnv;

const member = createMiddleware<AppEnv>(async (c, next) => {
  if (!(await workspaceRole(c.env, c.req.param("orgId")!, c.get("userId")))) return fail(404, "not_found", "No such team");
  await next();
});

/** Recordings a member may start a minute: each one makes a token on their own key. */
const SESSIONS_A_MINUTE = 20;
// As the app's error codes (packages/shared errors.ts): "not_configured" is what the composer answers with the Connect dialog.
const AS: Record<DictationError["code"], [status: 400 | 412 | 429 | 502, code: string]> = {
  no_key: [412, "not_configured"],
  key_refused: [412, "not_configured"],
  limit: [429, "rate_limited"],
  provider: [502, "failed"],
};
const failed = (e: unknown, saving = false) => {
  // A key refused while saving it is the form's mistake; refused later, the saved key has to be replaced.
  if (e instanceof DictationError) return saving && e.code === "key_refused" ? fail(400, "invalid", e.message) : fail(AS[e.code][0], AS[e.code][1], e.message);
  if (e instanceof SecretsUnavailable) return fail(503, "not_configured", "This server cannot keep keys yet");
  throw e;
};

const R = "/v1/orgs/:orgId/api/dictation";

dictationApi.put(R + "/key", session, member, async (c) => {
  const body = (await c.req.json().catch(() => null)) as { key?: unknown; provider?: unknown } | null;
  if (!body || typeof body.key !== "string") return fail(400, "invalid", "key is required");
  const provider = body.provider ?? DICTATION_PROVIDERS[0];
  if (!isDictationProvider(provider)) return fail(400, "invalid", "No such dictation provider");
  const user = c.get("userId");
  try {
    if (body.key.trim()) await saveDictationKey(renv(c), user, provider, body.key.trim());
    else await forgetDictationKey(renv(c), user);
  } catch (e) {
    return failed(e, true);
  }
  return c.json(await dictationSettings(renv(c), user));
});

dictationApi.post(R + "/session", session, member, async (c) => {
  const user = c.get("userId");
  if (!(await rateLimit(c.env.DB, "dictation:" + user, SESSIONS_A_MINUTE))) return fail(429, "rate_limited", "Too many recordings, try again in a minute");
  const body = (await c.req.json().catch(() => null)) as { languages?: unknown } | null;
  try {
    return c.json(await dictationGrant(renv(c), user, Array.isArray(body?.languages) ? body.languages.slice(0, 8) : []), 200, { "cache-control": "no-store" });
  } catch (e) {
    return failed(e);
  }
});
