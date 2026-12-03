// Antigravity (Google's agy CLI) for cloud workspaces: the Mac's one-button Google sign-in (handlemotion/dorks apps/server
// services/antigravitySignIn.ts) adapted to the Worker, which cannot run agy. A Google sign-in is one person's Antigravity
// entitlement, which Antigravity's terms do not let anyone share or pool: it is sealed in that person's personal workspace and handed
// only to the Antigravity sessions they start, there or in a team (src/runtime/agentAccounts.ts). A team's Gemini API key
// (GEMINI_API_KEY) serves members without one. As on the Mac, Dorks never handles Google's OAuth itself or calls Google with the token; only the
// unmodified agy reads it: agy's own sign-in (`agy acp`'s `authenticate`) runs in a short-lived Boat sandbox from the org's base snapshot (it has
// agy), with the browser opener stubbed so the consent link lands in a file. agy's OAuth client only redirects to a localhost
// port (Google's installed-app rule), so a callback on dorks.build is not possible: the person's browser ends on a page that
// cannot load. The Mac app's companion listens on that port on the person's Mac and sends the address here itself (handlemotion/dorks
// apps/server/src/services/signInCatcher.ts); from any other browser they paste it (`remote: true` in the view). The Worker relays it to
// agy's listener inside the sandbox, reads agy's token file and seals it as the org secret ANTIGRAVITY_OAUTH_TOKEN, which the bridge of each
// Antigravity session that person starts gets in configure (handlemotion/dorks infra/bridge/src/antigravity.ts, which runs `agy acp`). It also lists the models
// the account offers (`agy models`), then deletes the sandbox. A sign-in left waiting is removed by the minute cron.
import { recordCloudSandboxes } from "../cloud-credit/accounts";
import { personalOwner } from "../github/member";
import { NO_BASE } from "./baseSnapshot";
import { grantSandbox } from "../cloud-credit/credit";
import { buildBoat } from "./buildRuns";
import type { RuntimeEnv } from "./env";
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
const DIR = "/tmp/dorks-agy";
const TOKEN_FILE = `${DIR}/home/.gemini/antigravity-cli/antigravity-oauth-token`;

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

/** The script that runs agy's sign-in in the sandbox: a throwaway home, no keyring (so agy keeps its token file), a stub opener. */
const SIGN_IN_SCRIPT = `#!/bin/bash
R=${DIR}
rm -rf "$R/home" "$R/bin" "$R/link"; mkdir -p "$R/home" "$R/bin"; chmod 700 "$R"
printf '#!/bin/sh\\nfor a; do u="$a"; done\\nprintf "%%s" "$u" > ${DIR}/link\\n' > "$R/bin/open"
chmod 755 "$R/bin/open"; cp "$R/bin/open" "$R/bin/xdg-open"
AGY=$(command -v agy || echo /usr/local/bin/agy)
INIT='{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1,"clientCapabilities":{},"clientInfo":{"name":"dorks","version":"1"}}}'
AUTH='{"jsonrpc":"2.0","id":2,"method":"authenticate","params":{"methodId":"oauth-personal"}}'
cd "$R/home"
( printf '%s\\n%s\\n' "$INIT" "$AUTH"; sleep ${Math.round(SIGN_IN_TTL_MS / 1000) + 60} ) | HOME="$R/home" PATH="$R/bin:$PATH" BROWSER="$R/bin/open" \\
  DBUS_SESSION_BUS_ADDRESS=unix:path=/nonexistent/dorks-no-keyring timeout ${Math.round(SIGN_IN_TTL_MS / 1000) + 60} "$AGY" acp > "$R/acp.out" 2> "$R/acp.err"
`;

const messageOf = (e: unknown) => {
  const m = e instanceof Error ? e.message : "unknown error";
  return `${m.slice(0, 300)}${/[.!?]$/.test(m) ? "" : "."}`;
};

async function boatFor(env: RuntimeEnv, orgId: string, provider?: "teams" | "cloud") {
  try {
    return await buildBoat(env, orgId, provider);
  } catch (e) {
    throw new AntigravityError(409, "not_configured", messageOf(e));
  }
}

/** Deletes an attempt's sandbox (best effort: Boat's lifetime limit removes it anyway). */
async function dropSandbox(env: RuntimeEnv, orgId: string, r: Pick<Row, "sandbox_id" | "provider" | "boat_org">) {
  if (!r.sandbox_id) return;
  try {
    const boat = await boatFor(env, r.boat_org ?? orgId, (r.provider as "teams" | "cloud" | null) ?? undefined);
    await boat.driver.deleteSandbox(r.sandbox_id);
  } catch (e) {
    console.error("antigravity: could not delete the sign-in sandbox", messageOf(e));
  }
}

const fail = async (env: RuntimeEnv, orgId: string, attempt: string, error: string) => {
  await env.DB.prepare("update antigravity_sign_ins set state = 'failed', error = ?, url = null where org_id = ? and attempt = ?").bind(error, orgId, attempt).run();
};

/**
 * The Sign in button (POST /api/antigravity/sign-in): a sandbox runs agy's sign-in and the view carries Google's link. One sign-in
 * per org: one already waiting is returned as it is. Takes as long as the sandbox needs to start (seconds to a minute).
 */
export async function startSignIn(env: RuntimeEnv, orgId: string, userId: string, boatOrg = orgId): Promise<SignInView | null> {
  await ownSignIn(env, orgId, userId);
  if (await getSecret(env, orgId, ANTIGRAVITY_TOKEN)) return null;
  const now = Date.now();
  const current = await rowOf(env, orgId);
  if (current?.state === "signing_in" && now - current.started_at < SIGN_IN_TTL_MS - 60_000) return viewOf(current);
  if (current?.state === "installing" && now - current.started_at < START_STALE_MS) return viewOf(current);
  const attempt = crypto.randomUUID();
  // Claimed with a compare-and-set on the attempt seen, so two presses start one sandbox.
  const claim = current
    ? await env.DB.prepare(
        "update antigravity_sign_ins set attempt = ?, state = 'installing', provider = null, sandbox_id = null, url = null, error = null, started_by = ?, started_at = ?, boat_org = ? where org_id = ? and attempt = ?",
      )
        .bind(attempt, userId, now, boatOrg, orgId, current.attempt)
        .run()
    : await env.DB.prepare("insert or ignore into antigravity_sign_ins (org_id, attempt, state, started_by, started_at, boat_org) values (?, ?, 'installing', ?, ?, ?)")
        .bind(orgId, attempt, userId, now, boatOrg)
        .run();
  if (claim.meta.changes !== 1) return viewOf(await rowOf(env, orgId));
  if (current) await dropSandbox(env, orgId, current);

  try {
    const boat = await boatFor(env, boatOrg);
    if (!boat.base) throw new AntigravityError(409, "not_configured", boat.provider === "cloud" ? "Cloud sandboxes are not configured on this server (CLOUD_BOAT_SNAPSHOT)." : NO_BASE);
    if (boat.provider === "cloud") {
      const g = await grantSandbox(env, boatOrg);
      if (!g.ok) throw new AntigravityError(409, g.code, g.message);
    }
    const { id } = await boat.driver.createBuildSandbox({ name: "dorks-antigravity-sign-in", label: orgId, labelKey: "dorks-agy-sign-in", key: `dorks-agy-${attempt}`, from: boat.base });
    if (boat.provider === "cloud") await recordCloudSandboxes(env, boatOrg, [id]);
    const kept = await env.DB.prepare("update antigravity_sign_ins set sandbox_id = ?, provider = ? where org_id = ? and attempt = ?").bind(id, boat.provider, orgId, attempt).run();
    if (kept.meta.changes !== 1) {
      await boat.driver.deleteSandbox(id).catch(() => {});
      return viewOf(await rowOf(env, orgId));
    }
    await boat.driver.waitReady(id);
    await boat.driver.writeFile(id, `${DIR}/sign-in.sh`, SIGN_IN_SCRIPT, "utf8");
    await boat.driver.runDetached(id, `bash ${DIR}/sign-in.sh`);
    const res = await boat.driver.run(id, `for i in $(seq 1 150); do [ -s ${DIR}/link ] && break; sleep 0.4; done; cat ${DIR}/link 2>/dev/null`, 90);
    const url = res.stdout.trim();
    if (!url.startsWith("https://accounts.google.com/")) {
      const why = await boat.driver.run(id, `tail -c 400 ${DIR}/acp.err 2>/dev/null; tail -c 400 ${DIR}/acp.out 2>/dev/null`, 30).catch(() => null);
      console.error("antigravity: no sign-in link", (why?.stdout ?? "").replace(/\s+/g, " ").slice(0, 400));
      throw new AntigravityError(502, "failed", "The Antigravity CLI did not start the Google sign-in.");
    }
    const ok = await env.DB.prepare("update antigravity_sign_ins set state = 'signing_in', url = ? where org_id = ? and attempt = ?").bind(url, orgId, attempt).run();
    if (ok.meta.changes !== 1) await boat.driver.deleteSandbox(id).catch(() => {});
    return viewOf(await rowOf(env, orgId));
  } catch (e) {
    await fail(env, orgId, attempt, messageOf(e));
    const r = await rowOf(env, orgId);
    if (r?.attempt === attempt) await dropSandbox(env, orgId, r);
    if (e instanceof AntigravityError) throw e;
    console.error("antigravity: sign-in start failed", messageOf(e));
    throw new AntigravityError(502, "failed", `Could not start the Google sign-in: ${messageOf(e)}`);
  }
}

/**
 * POST /api/antigravity/sign-in/finish {url}: hands the address the browser ended on to agy's listener in the sandbox, then keeps
 * agy's token file as the org secret and the account's models. Null once signed in.
 */
export async function finishSignIn(env: RuntimeEnv, orgId: string, userId: string, pasted: unknown): Promise<SignInView | null> {
  await ownSignIn(env, orgId, userId);
  if (typeof pasted !== "string" || !pasted.trim() || pasted.length > 8192) throw new AntigravityError(400, "invalid", "Paste the whole address from the browser’s address bar.");
  const r = await rowOf(env, orgId);
  if (!r || r.state !== "signing_in" || !r.url || !r.sandbox_id || Date.now() - r.started_at > SIGN_IN_TTL_MS)
    throw new AntigravityError(409, "invalid", "No Google sign-in is waiting. Press Sign in again.");
  const callback = checkCallback(r.url, pasted);
  const boat = await boatFor(env, r.boat_org ?? orgId, (r.provider as "teams" | "cloud" | null) ?? undefined);
  const sandbox = r.sandbox_id;
  let token: string;
  try {
    await boat.driver.writeFile(sandbox, `${DIR}/callback`, callback, "utf8");
    const res = await boat.driver.run(
      sandbox,
      `curl -sS --max-time 30 -o /dev/null "$(cat ${DIR}/callback)"; rm -f ${DIR}/callback; for i in $(seq 1 100); do [ -s ${TOKEN_FILE} ] && break; sleep 0.3; done; [ -s ${TOKEN_FILE} ] && echo signed-in`,
      90,
    );
    if (!res.stdout.includes("signed-in")) {
      const why = await boat.driver.run(sandbox, `tail -c 300 ${DIR}/acp.out 2>/dev/null`, 30).catch(() => null);
      const m = /"message"\s*:\s*"([^"]{1,200})"/.exec(why?.stdout ?? "")?.[1];
      throw new AntigravityError(502, "failed", m ? `The Google sign-in did not finish: ${m}` : "The Google sign-in did not finish. Press Try again.");
    }
    // The account's models while agy is signed in here, then the token file as agy left it.
    const models = await boat.driver
      .run(
        sandbox,
        `cd ${DIR}/home && HOME=${DIR}/home DBUS_SESSION_BUS_ADDRESS=unix:path=/nonexistent/dorks-no-keyring timeout 60 "$(command -v agy || echo /usr/local/bin/agy)" models 2>/dev/null`,
        90,
      )
      .catch(() => null);
    if (models) await rememberModels(env, orgId, parseAgyModels(models.stdout));
    token = (await boat.driver.run(sandbox, `cat ${TOKEN_FILE}`, 30)).stdout.trim();
    try {
      if (!(JSON.parse(token) as { token?: unknown }).token) throw new Error("no token");
    } catch {
      throw new AntigravityError(502, "failed", "The Antigravity CLI saved a token Dorks does not understand.");
    }
  } catch (e) {
    if (e instanceof AntigravityError && e.status === 400) throw e;
    const message = e instanceof AntigravityError ? e.message : `The Google sign-in did not finish: ${messageOf(e)}`;
    await fail(env, orgId, r.attempt, message);
    await dropSandbox(env, orgId, r);
    throw e instanceof AntigravityError ? e : new AntigravityError(502, "failed", message);
  }
  await setSecret(env, orgId, ANTIGRAVITY_TOKEN, token, userId);
  await env.DB.prepare("delete from antigravity_sign_ins where org_id = ? and attempt = ?").bind(orgId, r.attempt).run();
  await dropSandbox(env, orgId, r);
  console.log(`antigravity: org ${orgId.slice(0, 8)} signed in with Google`);
  return null;
}

/** Sign out (Settings' antigravityToken: ""), or a token saved by hand: drops a sign-in in flight. */
export async function cancelSignIn(env: RuntimeEnv, orgId: string) {
  const r = await rowOf(env, orgId);
  if (!r) return;
  await env.DB.prepare("delete from antigravity_sign_ins where org_id = ? and attempt = ?").bind(orgId, r.attempt).run();
  await dropSandbox(env, orgId, r);
}

export async function signOut(env: RuntimeEnv, orgId: string) {
  await deleteSecret(env, orgId, ANTIGRAVITY_TOKEN);
  await cancelSignIn(env, orgId);
}

/** Minute cron: sign-ins nobody finished lose their sandbox and read as timed out; failed ones are forgotten after a day. */
export async function expireSignIns(env: RuntimeEnv, now = Date.now()) {
  const { results } = await env.DB.prepare(
    "select * from antigravity_sign_ins where sandbox_id is not null and ((state = 'signing_in' and started_at < ?1) or (state = 'installing' and started_at < ?2) or state = 'failed') limit 20",
  )
    .bind(now - SIGN_IN_TTL_MS, now - START_STALE_MS)
    .all<Row>();
  for (const r of results) {
    await dropSandbox(env, r.org_id, r);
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
