// Secure inputs in the session API (src/runtime/inputs.ts; apps/server's /api/dorks/:id/inputs): a session's card shows the requests
// still waiting (never values), and the member who started the session, or an owner or admin of the org, answers or dismisses one.
// Other members see the request but may not answer it: the values are secrets.
import { Hono, type Context } from "hono";
import { createMiddleware } from "hono/factory";
import { session, type AppEnv } from "../session";
import { workspaceRole } from "../teams";
import { fail } from "../util";
import type { RuntimeEnv } from "./env";
import { answerInput, canAnswerInput, InputError, pendingInputs } from "./inputs";
import { getSession } from "./lifecycle";
import { SetupError } from "../prodlike/setup";

export const inputsApi = new Hono<AppEnv>();
const renv = (c: Context<AppEnv>) => c.env as RuntimeEnv;

const member = createMiddleware<AppEnv>(async (c, next) => {
  if (!(await workspaceRole(c.env, c.req.param("orgId")!, c.get("userId")))) return fail(404, "not_found", "No such team");
  await next();
});

/** The org's live session :id, or null (another org's is the same 404 as none). */
async function sessionOf(c: Context<AppEnv>) {
  const s = await getSession(renv(c), c.req.param("id")!);
  return s && s.org_id === c.req.param("orgId") && !s.deleting ? s : null;
}

const P = "/v1/orgs/:orgId/api/dorks/:id/inputs";

inputsApi.get(P, session, member, async (c) => {
  const s = await sessionOf(c);
  if (!s) return fail(404, "not_found", "No such session");
  return c.json({ inputs: await pendingInputs(renv(c), s.id), canAnswer: await canAnswerInput(renv(c), s, c.get("userId")) });
});

/** {values: {field: value}, save?: {scope, title?}} or {dismiss: true}. */
inputsApi.post(`${P}/:requestId`, session, member, async (c) => {
  const s = await sessionOf(c);
  if (!s) return fail(404, "not_found", "No such session");
  if (!(await canAnswerInput(renv(c), s, c.get("userId")))) return fail(403, "forbidden", "Only who started this session, or an owner or admin of the team, can answer");
  const body = (await c.req.json().catch(() => ({}))) as { values?: unknown; dismiss?: unknown; save?: unknown };
  try {
    return c.json(await answerInput(renv(c), s, c.req.param("requestId")!, body, c.get("userId")));
  } catch (e) {
    if (e instanceof InputError) return fail(e.status, e.code, e.message);
    // A platform-custody answer the platform could not take (src/prodlike/setup.ts): said plainly, and the form stays open.
    if (e instanceof SetupError) return fail(e.status, e.code, e.message);
    throw e;
  }
});
