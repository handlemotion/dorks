// Codex (OpenAI's CLI, on the org's ChatGPT plan) for cloud orgs: the Mac's own ChatGPT sign-in (handlemotion/dorks apps/server
// services/codexSignIn.ts, lib/codexCli.ts) adapted to the Worker, which cannot run Codex. As on the Mac, the sign-in is Codex's own
// (`codex app-server`'s `account/login/start`), run here in a short-lived Boat sandbox from the org's base snapshot (it has Codex).
// Codex's OAuth client only redirects to its listener on 127.0.0.1:1455, so the person's browser ends on a page that cannot load
// and they paste its address (`remote: true`, as Antigravity's, src/runtime/antigravity.ts). The Worker relays it to the listener in
// the sandbox, reads Codex's saved sign-in (auth.json) and seals it as the org secret CODEX_AUTH_JSON, lists the plan's models
// (`model/list`), then deletes the sandbox.
//
// A session's sandbox never gets the refresh token: configure carries a current access token (`codexAuth`, the bridge signs Codex in
// with `chatgptAuthTokens`), and the bridge asks for a fresh one with the `codex_token` rpc when Codex reports it refused. Where the
// Mac has Codex refresh its own saved sign-in, the Worker refreshes it against Codex's issuer with Codex's client (the request Codex
// itself makes), one refresh per org at a time (codex_refresh), since the refresh token rotates.
import { recordCloudSandboxes } from "../cloud-credit/accounts";
import { NO_BASE } from "./baseSnapshot";
import { grantSandbox } from "../cloud-credit/credit";
import { buildBoat } from "./buildRuns";
import type { RuntimeEnv } from "./env";
import { deleteSecret, getSecret, secretNames, SecretsUnavailable, setSecret } from "./secrets";
import {
  accountOf,
  authOf,
  authUrlOf,
  checkCallback,
  cleanModels,
  CODEX_CLIENT_ID,
  CODEX_ISSUER,
  CodexError,
  expiresIn,
  parseModelList,
  parseSavedAuth,
  refreshedFile,
  refreshRevoked,
  type CodexAuth,
  type CodexModelChoice,
} from "./codexAuth.ts";

export { CodexError };

/** The org secret holding Codex's saved sign-in (its auth.json, refresh token included). Never in an agent's environment. */
export const CODEX_AUTH = "CODEX_AUTH_JSON";

/**
 * Codex in the cloud on its app-server ChatGPT login is off unless HOSTED_CODEX is "1": OpenAI permits hosted use only through Sign in
 * with ChatGPT, which needs their approval (docs/research/hosted-sign-ins-2026.md). Off, no cloud Codex worker starts or runs, its
 * sign-in is refused and the pickers hide it; Codex on a member's own Mac (a local worker) is their own runtime and stays.
 */
export const hostedCodexOn = (env: Pick<RuntimeEnv, "HOSTED_CODEX">) => env.HOSTED_CODEX === "1";
export const CODEX_OFF = "Codex in the cloud is off until OpenAI approves Sign in with ChatGPT for hosted apps. Codex still runs on your Mac: start it as a local worker.";

/** How long a sign-in may wait for the person to approve (Codex's own limit on the Mac is 15 minutes). */
export const SIGN_IN_TTL_MS = 15 * 60_000;
/** A start that never got its link (the Worker went away mid-start) is taken over after this long. */
const START_STALE_MS = 3 * 60_000;
/** An access token this close to expiry is refreshed before it is handed out (the Mac's margin). */
const REFRESH_MARGIN_S = 5 * 60;
/** A refused token reported within this long of a refresh gets the fresh one, not another refresh (many boxes, one refresh). */
const FORCE_COOLDOWN_MS = 60_000;
const LEASE_MS = 30_000;
const DIR = "/tmp/dorks-codex";
const AUTH_FILE = `${DIR}/home/auth.json`;

export type SignInState = "installing" | "signing_in" | "failed";
export interface SignInView {
  state: "signed_out" | SignInState;
  /** signing_in: OpenAI's sign-in page. */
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

const rowOf = (env: RuntimeEnv, orgId: string) => env.DB.prepare("select * from codex_sign_ins where org_id = ?").bind(orgId).first<Row>();

const viewOf = (r: Row | null): SignInView => {
  if (!r) return { state: "signed_out", remote: true };
  if (r.state === "signing_in" && Date.now() - r.started_at > SIGN_IN_TTL_MS) return { state: "failed", error: "The ChatGPT sign-in timed out. Press Try again.", remote: true };
  return { state: r.state, ...(r.url && r.state === "signing_in" ? { url: r.url } : {}), ...(r.error ? { error: r.error } : {}), remote: true };
};

/** Settings' codexSignIn: null once a sign-in is saved. */
export async function signInView(env: RuntimeEnv, orgId: string, hasAuth: boolean): Promise<SignInView | null> {
  if (hasAuth) return null;
  return viewOf(await rowOf(env, orgId));
}

/** Settings' codexAccount: the ChatGPT account the org signed in with, or null. */
export async function codexAccount(env: RuntimeEnv, orgId: string, hasAuth: boolean) {
  if (!hasAuth) return null;
  const saved = parseSavedAuth(await getSecret(env, orgId, CODEX_AUTH).catch(() => undefined));
  return saved ? accountOf(saved) : null;
}

/** Whether the org can start a Codex session: its ChatGPT sign-in is saved. */
export async function codexReady(env: RuntimeEnv, orgId: string, names?: string[]) {
  const have = names ?? (await secretNames(env, orgId).catch((e) => (e instanceof SecretsUnavailable ? [] : Promise.reject(e)))).map((n) => n.name);
  return have.includes(CODEX_AUTH);
}

/** The models the org's ChatGPT plan offers (listed at sign-in, or reported by a running Codex session); empty until then. */
export async function codexModels(env: RuntimeEnv, orgId: string): Promise<CodexModelChoice[]> {
  const row = await env.DB.prepare("select models from codex_models where org_id = ?").bind(orgId).first<{ models: string }>();
  try {
    return row ? cleanModels(JSON.parse(row.models)) : [];
  } catch {
    return [];
  }
}

export async function rememberCodexModels(env: RuntimeEnv, orgId: string, models: unknown) {
  const clean = cleanModels(models);
  if (!clean.length) return;
  await env.DB.prepare("insert into codex_models (org_id, models, updated_at) values (?1, ?2, ?3) on conflict (org_id) do update set models = ?2, updated_at = ?3")
    .bind(orgId, JSON.stringify(clean), Date.now())
    .run();
}

// ---- access tokens for sessions

const expired = () => new CodexError(412, "onboarding_incomplete", "Codex's ChatGPT sign-in has expired. Sign in with ChatGPT again in Settings › AI accounts.");

/**
 * A current ChatGPT access token for one of the org's Codex sessions (configure, `codex_token`), refreshed first when it is about to
 * expire, or `force`d (a box reported it refused) unless it was refreshed a moment ago. Null when the org has not signed in.
 */
export async function codexAuth(env: RuntimeEnv, orgId: string, opts: { force?: boolean } = {}): Promise<CodexAuth | null> {
  const raw = await getSecret(env, orgId, CODEX_AUTH);
  const saved = parseSavedAuth(raw);
  if (!saved) return null;
  const left = expiresIn(saved.access);
  const recent = Date.now() - Date.parse(String(saved.file.last_refresh ?? "")) < FORCE_COOLDOWN_MS;
  if ((!opts.force || recent) && left > REFRESH_MARGIN_S) return authOf(saved);
  return refresh(env, orgId, saved.access);
}

/** One refresh per org at a time: the lease holder refreshes; anyone else waits for the token it saves. */
async function refresh(env: RuntimeEnv, orgId: string, stale: string): Promise<CodexAuth> {
  const lease = crypto.randomUUID();
  const now = Date.now();
  const got = await env.DB.prepare("insert into codex_refresh (org_id, lease, until) values (?1, ?2, ?3) on conflict (org_id) do update set lease = ?2, until = ?3 where codex_refresh.until < ?4")
    .bind(orgId, lease, now + LEASE_MS, now)
    .run();
  if (got.meta.changes !== 1) {
    for (const end = Date.now() + LEASE_MS; Date.now() < end; await new Promise((r) => setTimeout(r, 500))) {
      const next = parseSavedAuth(await getSecret(env, orgId, CODEX_AUTH));
      if (!next) throw expired();
      if (next.access !== stale) return authOf(next);
    }
    throw new CodexError(502, "failed", "Codex's ChatGPT sign-in could not be refreshed. Try again.");
  }
  try {
    // The sign-in as it is now: another refresh may have finished between the read and the lease.
    const saved = parseSavedAuth(await getSecret(env, orgId, CODEX_AUTH));
    if (!saved) throw expired();
    if (saved.access !== stale) return authOf(saved);
    let res: Response;
    try {
      res = await fetch(`${CODEX_ISSUER}/oauth/token`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ client_id: CODEX_CLIENT_ID, grant_type: "refresh_token", refresh_token: saved.refresh, scope: "openid profile email" }),
      });
    } catch (e) {
      console.error("codex: refresh unreachable", e instanceof Error ? e.message : e);
      if (expiresIn(saved.access) > 0) return authOf(saved);
      throw new CodexError(502, "failed", "OpenAI could not be reached to refresh Codex's ChatGPT sign-in. Try again.");
    }
    const body = (await res.json().catch(() => null)) as { id_token?: unknown; access_token?: unknown; refresh_token?: unknown } | null;
    if (!res.ok || !body || typeof body.access_token !== "string") {
      if (refreshRevoked(res.status, body)) {
        // The refresh token is gone for good: the org is signed out, and Settings offers the sign-in again.
        console.error(`codex: org ${orgId.slice(0, 8)} sign-in refused on refresh (${res.status}); signed out`);
        await deleteSecret(env, orgId, CODEX_AUTH);
        throw expired();
      }
      console.error(`codex: refresh failed (${res.status})`);
      if (expiresIn(saved.access) > 0) return authOf(saved);
      throw new CodexError(502, "failed", "Codex's ChatGPT sign-in could not be refreshed. Try again.");
    }
    const file = refreshedFile(saved.file, body);
    await setSecret(env, orgId, CODEX_AUTH, JSON.stringify(file), null);
    return authOf(parseSavedAuth(JSON.stringify(file))!);
  } finally {
    await env.DB.prepare("delete from codex_refresh where org_id = ? and lease = ?").bind(orgId, lease).run();
  }
}

// ---- the sign-in

/** The app-server requests, as Codex's sign-in on the Mac makes them (lib/codexCli.ts): initialize, then the ChatGPT login. */
const INIT = JSON.stringify({ id: 1, method: "initialize", params: { clientInfo: { name: "dorks", title: "Dorks", version: "1" } } });
const INITIALIZED = JSON.stringify({ method: "initialized", params: {} });
const LOGIN = JSON.stringify({ id: 2, method: "account/login/start", params: { type: "chatgpt" } });
const MODELS = JSON.stringify({ id: 2, method: "model/list", params: { limit: 100, includeHidden: false } });

/** Codex in the sandbox: a throwaway home, no keyring (so it saves auth.json), no API key, a browser opener that does nothing. */
const PRELUDE = `R=${DIR}
CODEX=$(command -v codex || ls -1 /home/user/.nvm/versions/node/*/bin/codex /usr/local/bin/codex 2>/dev/null | tail -1)
export CODEX_HOME="$R/home" OPENAI_API_KEY= CODEX_API_KEY= BROWSER=true DBUS_SESSION_BUS_ADDRESS=unix:path=/nonexistent/dorks-no-keyring
STORE='cli_auth_credentials_store="file"'
`;
const TTL_S = Math.round(SIGN_IN_TTL_MS / 1000) + 60;
const SIGN_IN_SCRIPT = `#!/bin/bash
${PRELUDE}rm -rf "$R/home" "$R/out" "$R/err"; mkdir -p "$R/home"; chmod 700 "$R" "$R/home"; cd "$R/home"
( printf '%s\\n%s\\n%s\\n' '${INIT}' '${INITIALIZED}' '${LOGIN}'; sleep ${TTL_S} ) | timeout ${TTL_S} "$CODEX" app-server -c "$STORE" --listen stdio:// > "$R/out" 2> "$R/err"
`;
/** Once signed in: the plan's models from a second app-server on the same home (the sign-in's own is stopped first). */
const MODELS_SCRIPT = `#!/bin/bash
${PRELUDE}pkill -f "app-server -c $STORE" 2>/dev/null; cd "$R/home"; rm -f "$R/models.out"
( printf '%s\\n%s\\n%s\\n' '${INIT}' '${INITIALIZED}' '${MODELS}'; for i in $(seq 1 100); do grep -q '"id":2' "$R/models.out" 2>/dev/null && break; sleep 0.5; done ) | timeout 70 "$CODEX" app-server -c "$STORE" --listen stdio:// > "$R/models.out" 2>/dev/null
grep '"id":2' "$R/models.out" | head -c 400000
`;

const messageOf = (e: unknown) => {
  const m = e instanceof Error ? e.message : "unknown error";
  return `${m.slice(0, 300)}${/[.!?]$/.test(m) ? "" : "."}`;
};

async function boatFor(env: RuntimeEnv, orgId: string, provider?: "teams" | "cloud") {
  try {
    return await buildBoat(env, orgId, provider);
  } catch (e) {
    throw new CodexError(409, "not_configured", messageOf(e));
  }
}

/** Deletes an attempt's sandbox (best effort: Boat's lifetime limit removes it anyway). */
async function dropSandbox(env: RuntimeEnv, orgId: string, r: Pick<Row, "sandbox_id" | "provider" | "boat_org">) {
  if (!r.sandbox_id) return;
  try {
    const boat = await boatFor(env, r.boat_org ?? orgId, (r.provider as "teams" | "cloud" | null) ?? undefined);
    await boat.driver.deleteSandbox(r.sandbox_id);
  } catch (e) {
    console.error("codex: could not delete the sign-in sandbox", messageOf(e));
  }
}

const fail = async (env: RuntimeEnv, orgId: string, attempt: string, error: string) => {
  await env.DB.prepare("update codex_sign_ins set state = 'failed', error = ?, url = null where org_id = ? and attempt = ?").bind(error, orgId, attempt).run();
};

/**
 * The Sign in button (POST /api/codex/sign-in): a sandbox runs Codex's sign-in and the view carries OpenAI's link. One sign-in per
 * org: one already waiting is returned as it is. Takes as long as the sandbox needs to start (seconds to a minute).
 */
export async function startSignIn(env: RuntimeEnv, orgId: string, userId: string, boatOrg = orgId): Promise<SignInView | null> {
  if (await getSecret(env, orgId, CODEX_AUTH)) return null;
  const now = Date.now();
  const current = await rowOf(env, orgId);
  if (current?.state === "signing_in" && now - current.started_at < SIGN_IN_TTL_MS - 60_000) return viewOf(current);
  if (current?.state === "installing" && now - current.started_at < START_STALE_MS) return viewOf(current);
  const attempt = crypto.randomUUID();
  // Claimed with a compare-and-set on the attempt seen, so two presses start one sandbox.
  const claim = current
    ? await env.DB.prepare(
        "update codex_sign_ins set attempt = ?, state = 'installing', provider = null, sandbox_id = null, url = null, error = null, started_by = ?, started_at = ?, boat_org = ? where org_id = ? and attempt = ?",
      )
        .bind(attempt, userId, now, boatOrg, orgId, current.attempt)
        .run()
    : await env.DB.prepare("insert or ignore into codex_sign_ins (org_id, attempt, state, started_by, started_at, boat_org) values (?, ?, 'installing', ?, ?, ?)")
        .bind(orgId, attempt, userId, now, boatOrg)
        .run();
  if (claim.meta.changes !== 1) return viewOf(await rowOf(env, orgId));
  if (current) await dropSandbox(env, orgId, current);

  try {
    const boat = await boatFor(env, boatOrg);
    if (!boat.base) throw new CodexError(409, "not_configured", boat.provider === "cloud" ? "Cloud sandboxes are not configured on this server (CLOUD_BOAT_SNAPSHOT)." : NO_BASE);
    if (boat.provider === "cloud") {
      const g = await grantSandbox(env, boatOrg);
      if (!g.ok) throw new CodexError(409, g.code, g.message);
    }
    const { id } = await boat.driver.createBuildSandbox({ name: "dorks-codex-sign-in", label: orgId, labelKey: "dorks-codex-sign-in", key: `dorks-codex-${attempt}`, from: boat.base });
    if (boat.provider === "cloud") await recordCloudSandboxes(env, boatOrg, [id]);
    const kept = await env.DB.prepare("update codex_sign_ins set sandbox_id = ?, provider = ? where org_id = ? and attempt = ?").bind(id, boat.provider, orgId, attempt).run();
    if (kept.meta.changes !== 1) {
      await boat.driver.deleteSandbox(id).catch(() => {});
      return viewOf(await rowOf(env, orgId));
    }
    await boat.driver.waitReady(id);
    await boat.driver.writeFile(id, `${DIR}/sign-in.sh`, SIGN_IN_SCRIPT, "utf8");
    await boat.driver.writeFile(id, `${DIR}/models.sh`, MODELS_SCRIPT, "utf8");
    await boat.driver.runDetached(id, `bash ${DIR}/sign-in.sh`);
    const res = await boat.driver.run(id, `for i in $(seq 1 150); do grep -q '"id":2' ${DIR}/out 2>/dev/null && break; sleep 0.4; done; grep '"id":2' ${DIR}/out | head -c 16000`, 90);
    const url = authUrlOf(res.stdout);
    if (!url) {
      const why = await boat.driver.run(id, `tail -c 400 ${DIR}/err 2>/dev/null; tail -c 400 ${DIR}/out 2>/dev/null`, 30).catch(() => null);
      console.error("codex: no sign-in link", (why?.stdout ?? "").replace(/\s+/g, " ").slice(0, 400));
      throw new CodexError(502, "failed", "The Codex CLI did not start the ChatGPT sign-in.");
    }
    const ok = await env.DB.prepare("update codex_sign_ins set state = 'signing_in', url = ? where org_id = ? and attempt = ?").bind(url, orgId, attempt).run();
    if (ok.meta.changes !== 1) await boat.driver.deleteSandbox(id).catch(() => {});
    return viewOf(await rowOf(env, orgId));
  } catch (e) {
    await fail(env, orgId, attempt, messageOf(e));
    const r = await rowOf(env, orgId);
    if (r?.attempt === attempt) await dropSandbox(env, orgId, r);
    if (e instanceof CodexError) throw e;
    console.error("codex: sign-in start failed", messageOf(e));
    throw new CodexError(502, "failed", `Could not start the ChatGPT sign-in: ${messageOf(e)}`);
  }
}

/**
 * POST /api/codex/sign-in/finish {url}: hands the address the browser ended on to Codex's listener in the sandbox, then keeps Codex's
 * saved sign-in as the org secret and the plan's models. Null once signed in.
 */
export async function finishSignIn(env: RuntimeEnv, orgId: string, userId: string, pasted: unknown): Promise<SignInView | null> {
  if (typeof pasted !== "string" || !pasted.trim() || pasted.length > 8192) throw new CodexError(400, "invalid", "Paste the whole address from the browser’s address bar.");
  const r = await rowOf(env, orgId);
  if (!r || r.state !== "signing_in" || !r.url || !r.sandbox_id || Date.now() - r.started_at > SIGN_IN_TTL_MS)
    throw new CodexError(409, "invalid", "No ChatGPT sign-in is waiting. Press Sign in again.");
  const callback = checkCallback(r.url, pasted);
  const boat = await boatFor(env, r.boat_org ?? orgId, (r.provider as "teams" | "cloud" | null) ?? undefined);
  const sandbox = r.sandbox_id;
  let saved: string;
  try {
    await boat.driver.writeFile(sandbox, `${DIR}/callback`, callback, "utf8");
    const res = await boat.driver.run(
      sandbox,
      `curl -sS --max-time 30 -o /dev/null "$(cat ${DIR}/callback)"; rm -f ${DIR}/callback; for i in $(seq 1 100); do [ -s ${AUTH_FILE} ] && break; sleep 0.3; done; [ -s ${AUTH_FILE} ] && echo signed-in`,
      90,
    );
    if (!res.stdout.includes("signed-in")) {
      const why = await boat.driver.run(sandbox, `grep 'account/login/completed' ${DIR}/out | tail -c 400`, 30).catch(() => null);
      const m = /"error"\s*:\s*"([^"]{1,200})"/.exec(why?.stdout ?? "")?.[1];
      throw new CodexError(502, "failed", m ? `The ChatGPT sign-in did not finish: ${m}` : "The ChatGPT sign-in did not finish. Press Try again.");
    }
    // The plan's models while Codex is signed in here, then the sign-in as Codex saved it.
    const models = await boat.driver.run(sandbox, `bash ${DIR}/models.sh`, 100).catch(() => null);
    if (models) await rememberCodexModels(env, orgId, parseModelList(models.stdout));
    saved = (await boat.driver.run(sandbox, `cat ${AUTH_FILE}`, 30)).stdout.trim();
    if (!parseSavedAuth(saved)) throw new CodexError(502, "failed", "The Codex CLI saved a sign-in Dorks does not understand.");
  } catch (e) {
    if (e instanceof CodexError && e.status === 400) throw e;
    const message = e instanceof CodexError ? e.message : `The ChatGPT sign-in did not finish: ${messageOf(e)}`;
    await fail(env, orgId, r.attempt, message);
    await dropSandbox(env, orgId, r);
    throw e instanceof CodexError ? e : new CodexError(502, "failed", message);
  }
  await setSecret(env, orgId, CODEX_AUTH, saved, userId);
  await env.DB.prepare("delete from codex_sign_ins where org_id = ? and attempt = ?").bind(orgId, r.attempt).run();
  await dropSandbox(env, orgId, r);
  console.log(`codex: org ${orgId.slice(0, 8)} signed in with ChatGPT`);
  return null;
}

/** Drops a sign-in in flight (sign out, or the org going away). */
export async function cancelSignIn(env: RuntimeEnv, orgId: string) {
  const r = await rowOf(env, orgId);
  if (!r) return;
  await env.DB.prepare("delete from codex_sign_ins where org_id = ? and attempt = ?").bind(orgId, r.attempt).run();
  await dropSandbox(env, orgId, r);
}

/** DELETE /api/codex/sign-in: the org's ChatGPT sign-in goes; running Codex sessions keep their access token until it expires. */
export async function signOut(env: RuntimeEnv, orgId: string) {
  await deleteSecret(env, orgId, CODEX_AUTH);
  await cancelSignIn(env, orgId);
}

/** Minute cron: sign-ins nobody finished lose their sandbox and read as timed out; failed ones are forgotten after a day. */
export async function expireSignIns(env: RuntimeEnv, now = Date.now()) {
  const { results } = await env.DB.prepare(
    "select * from codex_sign_ins where sandbox_id is not null and ((state = 'signing_in' and started_at < ?1) or (state = 'installing' and started_at < ?2) or state = 'failed') limit 20",
  )
    .bind(now - SIGN_IN_TTL_MS, now - START_STALE_MS)
    .all<Row>();
  for (const r of results) {
    await dropSandbox(env, r.org_id, r);
    await env.DB.prepare(
      "update codex_sign_ins set sandbox_id = null, state = 'failed', url = null, error = coalesce(error, 'The ChatGPT sign-in timed out. Press Try again.') where org_id = ? and attempt = ?",
    )
      .bind(r.org_id, r.attempt)
      .run();
  }
  await env.DB.prepare("delete from codex_sign_ins where state = 'failed' and sandbox_id is null and started_at < ?")
    .bind(now - 24 * 3600_000)
    .run();
  await env.DB.prepare("delete from codex_refresh where until < ?")
    .bind(now - LEASE_MS)
    .run();
}
