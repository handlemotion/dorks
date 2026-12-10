// Where OpenRouter's sign-in on a dork's connect card sends the browser back (src/runtime/modelCredentials.ts). No session: the
// single-use, random state in the path, made with the card for its member, is the capability.
import { Hono } from "hono";
import type { RuntimeEnv } from "./env";
import { callbackPage } from "./mcpOAuthFlow";
import { finishOpenRouter, OPENROUTER_CALLBACK } from "./modelCredentials";

export const modelCredentialsApi = new Hono<{ Bindings: RuntimeEnv }>();

modelCredentialsApi.get(`${OPENROUTER_CALLBACK}/:state`, async (c) => {
  const r = await finishOpenRouter(c.env, c.req.param("state"), c.req.query("code"));
  return c.html(callbackPage(r), r.ok ? 200 : 400, { "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'", "referrer-policy": "no-referrer" });
});
