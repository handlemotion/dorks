// Antigravity (Google's agy CLI) for cloud workspaces: the Mac's one-button Google sign-in (handlemotion/dorks apps/server
// services/antigravitySignIn.ts) adapted to the Worker, which cannot run agy. A Google sign-in is one person's Antigravity
// entitlement, which Antigravity's terms do not let anyone share or pool: it is sealed in that person's personal workspace and handed
// only to the Antigravity sessions they start, there or in a team (src/runtime/agentAccounts.ts). A team's Gemini API key
// (GEMINI_API_KEY) serves members without one. As on the Mac, Dorks never handles Google's OAuth itself or calls Google with the token;
// only the unmodified agy reads it: agy's own sign-in (`agy acp`'s `authenticate`) runs in a short-lived Cloudflare Container
// (src/runtime/nerdContainer.ts, the same image coordinator dorks run on — no Boat required), with the browser opener stubbed so the
// consent link is returned to the Worker. agy's OAuth client only redirects to a localhost port (Google's installed-app rule), so a
// callback on dorks.build is not possible: the person's browser ends on a page that cannot load. The Mac app's companion listens on
// that port on the person's Mac and sends the address here itself (handlemotion/dorks apps/server/src/services/signInCatcher.ts);
// from any other browser they paste it (`remote: true` in the view). The Worker relays it to agy's listener inside the container,
// reads agy's token file and seals it as the org secret ANTIGRAVITY_OAUTH_TOKEN, which the bridge of each Antigravity session that
// person starts gets in configure (handlemotion/dorks infra/bridge/src/antigravity.ts, which runs `agy acp`). It also lists the models
// the account offers (`agy models`), then destroys the container. A sign-in left waiting is removed by the minute cron.
import { personalOwner } from "../github/member";
import type { RuntimeEnv } from "./env";
import { destroyAgySignInContainer, finishAgySignInContainer, startAgySignInContainer } from "./nerdContainerRef";
import { deleteSecret, getSecret, secretNames, SecretsUnavailable, setSecret } from "./secrets";
import { AGY_SLUG, AntigravityError, checkCallback, parseAgyModels } from "./antigravityAgy.ts";

export { AGY_SLUG, AntigravityError };

export const ANTIGRAVITY_TOKEN = "ANTIGRAVITY_OAUTH_TOKEN";
export const GEMINI_API_KEY = "GEMINI_API_KEY";
/** Org secrets that sign agy in: a personal workspace's Google sign-in (agy's token file), or a Gemini API key (the bridge picks). */
export const ANTIGRAVITY_SECRETS = [ANTIGRAVITY_TOKEN, GEMINI_API_KEY] as const;
const PERSONAL_ONLY = "Sign in to Antigravity under Your subscriptions in Settings › Connections: a Google sign-in is one person's and cannot serve a team.";

/** How long a sign-in may wait for the person to approve (agy's own limit on the Mac is 15 minutes). */
export const SIGN_IN_TTL_MS = 15 * 60_000;
/** A start that never got its link (the Worker went away mid-start) is taken over after this long. */
const START_STALE_MS = 3 * 60_000;

export type SignInState = "installing" | "signing_in" | "failed";
export interface SignInView {
  state: "signed_out" | SignInState;
  /** signing_in: Google's consent page. */
  url?: string;
  error?: string;
  /** The sign-in runs away from this browser: the address the browser ends on must be pasted (finish). */
  remote?: true;
}

type Row = {
  org_id: string;
  attempt: string;
  state: SignInState;
  provider: string | null;
  sandbox_id: string | null;
  url: string | null;
  error: string | null;
  started_at: number;
  boat_org?: string | null;
};

const rowOf = (env: RuntimeEnv, orgId: string) => env.DB.prepare("select * from antigravity_sign_ins where org_id = ?").bind(orgId).first<Row>();

const viewOf = (r: Row | null): SignInView => {
  if (!r) return { state: "signed_out", remote: true };
  if (r.state === "signing_in" && Date.now() - r.started_at > SIGN_IN_TTL_MS) return { state: "failed", error: "The Google sign-in timed out. Press Try again.", remote: true };
  return { state: r.state, ...(r.url && r.state === "signing_in" ? { url: r.url } : {}), ...(r.error ? { error: r.error } : {}), remote: true };
};

/** Settings' antigravitySignIn: null once a sign-in is saved. */
export async function signInView(env: RuntimeEnv, orgId: string, hasToken: boolean): Promise<SignInView | null> {
  if (hasToken) return null;
  return viewOf(await rowOf(env, orgId));
}

/** The models `agy models` listed for the org's sign-in (or that a running Antigravity session reported); empty until then. */
export async function antigravityModels(env: RuntimeEnv, orgId: string): Promise<{ model: string; name: string; efforts: [] }[]> {
  const row = await env.DB.prepare("select models from antigravity_models where org_id = ?").bind(orgId).first<{ models: string }>();
  try {
    const list = row ? (JSON.parse(row.models) as { model: string; name: string }[]) : [];
    return list.map((m) => ({ model: m.model, name: m.name, efforts: [] }));
  } catch {
    return [];
  }
}

export async function rememberModels(env: RuntimeEnv, orgId: string, models: unknown) {
  if (!Array.isArray(models)) return;
  const clean: { model: string; name: string }[] = [];
  for (const m of models as { model?: unknown; name?: unknown }[]) {
    if (typeof m?.model !== "string" || !AGY_SLUG.test(m.model) || clean.some((x) => x.model === m.model)) continue;
    clean.push({ model: m.model, name: (typeof m.name === "string" && m.name.trim() ? m.name.trim() : m.model).slice(0, 80) });
  }
  if (!clean.length) return;
  await env.DB.prepare("insert into antigravity_models (org_id, models, updated_at) values (?1, ?2, ?3) on conflict (org_id) do update set models = ?2, updated_at = ?3")
    .bind(orgId, JSON.stringify(clean.slice(0, 100)), Date.now())
    .run();
}

/** The workspace's Google sign-in (agy's token file): a personal workspace's only. A team's (saved before) is never used. */
export async function antigravityToken(env: RuntimeEnv, orgId: string) {
  return (await personalOwner(env, orgId)) ? getSecret(env, orgId, ANTIGRAVITY_TOKEN) : undefined;
}

/** Whether the workspace can start an Antigravity session: its owner's Google sign-in (a personal workspace), or a Gemini API key. */
export async function antigravityReady(env: RuntimeEnv, orgId: string) {
  const [names, personal] = await Promise.all([secretNames(env, orgId).catch((e) => (e instanceof SecretsUnavailable ? [] : Promise.reject(e))), personalOwner(env, orgId)]);
  return names.some((n) => n.name === GEMINI_API_KEY || (n.name === ANTIGRAVITY_TOKEN && !!personal));
}

/** Only the owner of a personal workspace signs Antigravity in, for themselves. */
async function ownSignIn(env: RuntimeEnv, orgId: string, userId: string) {
  if ((await personalOwner(env, orgId)) !== userId) throw new AntigravityError(403, "forbidden", PERSONAL_ONLY);
}

const messageOf = (e: unknown) => {
  const m = e instanceof Error ? e.message : "unknown error";
  return `${m.slice(0, 300)}${/[.!?]$/.test(m) ? "" : "."}`;
};

/** Destroys an attempt's sign-in container (best effort: its inactivity timeout also stops it). */
async function dropSignInContainer(env: RuntimeEnv, orgId: string, r: Pick<Row, "attempt" | "sandbox_id" | "provider">) {
  if (!r.sandbox_id || r.provider !== "container") return;
  try {
    await destroyAgySignInContainer(env, orgId, r.attempt);
  } catch (e) {
    console.error("antigravity: could not destroy the sign-in container", messageOf(e));
  }
}

const fail = async (env: RuntimeEnv, orgId: string, attempt: string, error: string) => {
  await env.DB.prepare("update antigravity_sign_ins set state = 'failed', error = ?, url = null where org_id = ? and attempt = ?").bind(error, orgId, attempt).run();
};

/**
 * The Sign in button (POST /api/antigravity/sign-in): a Cloudflare Container runs agy's sign-in and the view carries Google's link.
 * One sign-in per org: one already waiting is returned as it is. No Boat account is needed.
 */
export async function startSignIn(env: RuntimeEnv, orgId: string, userId: string, _boatOrg = orgId): Promise<SignInView | null> {
  await ownSignIn(env, orgId, userId);
  if (await getSecret(env, orgId, ANTIGRAVITY_TOKEN)) return null;
  const now = Date.now();
  const current = await rowOf(env, orgId);
  if (current?.state === "signing_in" && current.provider === "container" && now - current.started_at < SIGN_IN_TTL_MS - 60_000) return viewOf(current);
  if (current?.state === "installing" && now - current.started_at < START_STALE_MS) return viewOf(current);
  const attempt = crypto.randomUUID();
  const sandboxId = `cf-agy:${attempt}`;
  // Claimed with a compare-and-set on the attempt seen, so two presses start one container.
  const claim = current
    ? await env.DB.prepare(
        "update antigravity_sign_ins set attempt = ?, state = 'installing', provider = 'container', sandbox_id = ?, url = null, error = null, started_by = ?, started_at = ?, boat_org = null where org_id = ? and attempt = ?",
      )
        .bind(attempt, sandboxId, userId, now, orgId, current.attempt)
        .run()
    : await env.DB.prepare("insert or ignore into antigravity_sign_ins (org_id, attempt, state, provider, sandbox_id, started_by, started_at) values (?, ?, 'installing', 'container', ?, ?, ?)")
        .bind(orgId, attempt, sandboxId, userId, now)
        .run();
  if (claim.meta.changes !== 1) return viewOf(await rowOf(env, orgId));
  if (current) await dropSignInContainer(env, orgId, current);

  try {
    const { url } = await startAgySignInContainer(env, orgId, attempt);
    if (!url.startsWith("https://accounts.google.com/")) {
      throw new AntigravityError(502, "failed", "The Antigravity CLI did not start the Google sign-in.");
    }
    const ok = await env.DB.prepare("update antigravity_sign_ins set state = 'signing_in', url = ? where org_id = ? and attempt = ?").bind(url, orgId, attempt).run();
    if (ok.meta.changes !== 1) await destroyAgySignInContainer(env, orgId, attempt).catch(() => {});
    return viewOf(await rowOf(env, orgId));
  } catch (e) {
    await fail(env, orgId, attempt, messageOf(e));
    await destroyAgySignInContainer(env, orgId, attempt).catch(() => {});
    if (e instanceof AntigravityError) throw e;
    console.error("antigravity: sign-in start failed", messageOf(e));
    throw new AntigravityError(502, "failed", `Could not start the Google sign-in: ${messageOf(e)}`);
  }
}

/**
 * POST /api/antigravity/sign-in/finish {url}: hands the address the browser ended on to agy's listener in the container, then keeps
 * agy's token file as the org secret and the account's models. Null once signed in.
 */
export async function finishSignIn(env: RuntimeEnv, orgId: string, userId: string, pasted: unknown): Promise<SignInView | null> {
  await ownSignIn(env, orgId, userId);
  if (typeof pasted !== "string" || !pasted.trim() || pasted.length > 8192) throw new AntigravityError(400, "invalid", "Paste the whole address from the browser’s address bar.");
  const r = await rowOf(env, orgId);
  if (!r || r.state !== "signing_in" || r.provider !== "container" || !r.url || !r.sandbox_id || Date.now() - r.started_at > SIGN_IN_TTL_MS)
    throw new AntigravityError(409, "invalid", "No Google sign-in is waiting. Press Sign in again.");
  const callback = checkCallback(r.url, pasted);
  let token: string;
  try {
    const result = await finishAgySignInContainer(env, orgId, r.attempt, callback);
    if (result.modelsOutput) await rememberModels(env, orgId, parseAgyModels(result.modelsOutput));
    token = result.token.trim();
    try {
      if (!(JSON.parse(token) as { token?: unknown }).token) throw new Error("no token");
    } catch {
      throw new AntigravityError(502, "failed", "The Antigravity CLI saved a token Dorks does not understand.");
    }
  } catch (e) {
    if (e instanceof AntigravityError && e.status === 400) throw e;
    const message = e instanceof AntigravityError ? e.message : `The Google sign-in did not finish: ${messageOf(e)}`;
    await fail(env, orgId, r.attempt, message);
    await dropSignInContainer(env, orgId, r);
    throw e instanceof AntigravityError ? e : new AntigravityError(502, "failed", message);
  }
  await setSecret(env, orgId, ANTIGRAVITY_TOKEN, token, userId);
  await env.DB.prepare("delete from antigravity_sign_ins where org_id = ? and attempt = ?").bind(orgId, r.attempt).run();
  console.log(`antigravity: org ${orgId.slice(0, 8)} signed in with Google`);
  return null;
}

/** Sign out (Settings' antigravityToken: ""), or a token saved by hand: drops a sign-in in flight. */
export async function cancelSignIn(env: RuntimeEnv, orgId: string) {
  const r = await rowOf(env, orgId);
  if (!r) return;
  await env.DB.prepare("delete from antigravity_sign_ins where org_id = ? and attempt = ?").bind(orgId, r.attempt).run();
  await dropSignInContainer(env, orgId, r);
}

export async function signOut(env: RuntimeEnv, orgId: string) {
  await deleteSecret(env, orgId, ANTIGRAVITY_TOKEN);
  await cancelSignIn(env, orgId);
}

/** Minute cron: sign-ins nobody finished lose their container and read as timed out; failed ones are forgotten after a day. */
export async function expireSignIns(env: RuntimeEnv, now = Date.now()) {
  const { results } = await env.DB.prepare(
    "select * from antigravity_sign_ins where sandbox_id is not null and ((state = 'signing_in' and started_at < ?1) or (state = 'installing' and started_at < ?2) or state = 'failed') limit 20",
  )
    .bind(now - SIGN_IN_TTL_MS, now - START_STALE_MS)
    .all<Row>();
  for (const r of results) {
    await dropSignInContainer(env, r.org_id, r);
    await env.DB.prepare(
      "update antigravity_sign_ins set sandbox_id = null, state = 'failed', url = null, error = coalesce(error, 'The Google sign-in timed out. Press Try again.') where org_id = ? and attempt = ?",
    )
      .bind(r.org_id, r.attempt)
      .run();
  }
  await env.DB.prepare("delete from antigravity_sign_ins where state = 'failed' and sandbox_id is null and started_at < ?")
    .bind(now - 24 * 3600_000)
    .run();
}
