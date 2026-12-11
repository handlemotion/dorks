// The Dorks GitHub App (docs/org-runtime.md, "Decisions"): GitHub identity for cloud orgs. Webhooks reach the Worker
// (src/github/routes.ts), each org links the installations its members install, and installation tokens are minted per use
// (1 hour) and never stored. The App is "Dorks Agents" (github.com/apps/dorks-agents); its settings are the owner's.
import type { RuntimeEnv } from "../runtime/env";

export type GithubAppEnv = RuntimeEnv & {
  /** The App's numeric id, the JWT issuer. */
  GITHUB_APP_ID?: string;
  /** The App's slug, github.com/apps/<slug>: its bot comments as <slug>[bot]. */
  GITHUB_APP_SLUG?: string;
  /** The App's private key, PEM (GitHub hands out PKCS#1, "BEGIN RSA PRIVATE KEY"; PKCS#8 works too). Secret. */
  GITHUB_APP_PRIVATE_KEY?: string;
  /** The webhook secret set on the App. Secret. */
  GITHUB_APP_WEBHOOK_SECRET?: string;
  /** The App's OAuth client: a member proves on install that they can see the installation. The secret is a Worker secret. */
  GITHUB_APP_CLIENT_ID?: string;
  GITHUB_APP_CLIENT_SECRET?: string;
  /** Tests only: where GitHub's REST API is (default https://api.github.com), and its web origin for OAuth. */
  GITHUB_API_URL?: string;
  GITHUB_WEB_URL?: string;
};

export class GithubAppError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const api = (env: GithubAppEnv) => (env.GITHUB_API_URL ?? "https://api.github.com").replace(/\/$/, "");
export const webUrl = (env: GithubAppEnv) => (env.GITHUB_WEB_URL ?? "https://github.com").replace(/\/$/, "");
export const botLogin = (env: GithubAppEnv) => (env.GITHUB_APP_SLUG ? `${env.GITHUB_APP_SLUG}[bot]` : null);

const enc = new TextEncoder();
const b64url = (bytes: Uint8Array | ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
const hex = (bytes: ArrayBuffer) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");

// ---- the App's JWT (RS256, 10 minutes, iat 60 s in the past for clock drift)

/** DER length bytes. */
const derLen = (n: number) => (n < 0x80 ? [n] : n < 0x100 ? [0x81, n] : n < 0x10000 ? [0x82, n >> 8, n & 0xff] : [0x83, n >> 16, (n >> 8) & 0xff, n & 0xff]);
const der = (tag: number, body: Uint8Array) => new Uint8Array([tag, ...derLen(body.length), ...body]);

/** PKCS#1 RSAPrivateKey wrapped as PKCS#8 PrivateKeyInfo, the only RSA private form WebCrypto imports. */
export function pkcs1ToPkcs8(pkcs1: Uint8Array): Uint8Array {
  const version = new Uint8Array([0x02, 0x01, 0x00]);
  const algorithm = new Uint8Array([0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00]); // rsaEncryption, NULL
  return der(0x30, new Uint8Array([...version, ...algorithm, ...der(0x04, pkcs1)]));
}

const keys = new Map<string, Promise<CryptoKey>>();
function signingKey(pem: string): Promise<CryptoKey> {
  let key = keys.get(pem);
  if (!key) {
    const body = pem
      .replace(/-----[^-]+-----/g, "")
      .replace(/\\n/g, "")
      .replace(/\s+/g, "");
    const bytes = Uint8Array.from(atob(body), (ch) => ch.charCodeAt(0));
    const pkcs8 = pem.includes("BEGIN RSA PRIVATE KEY") ? pkcs1ToPkcs8(bytes) : bytes;
    key = crypto.subtle.importKey("pkcs8", pkcs8, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
    keys.set(pem, key);
    key.catch(() => keys.delete(pem));
  }
  return key;
}

export const configured = (env: GithubAppEnv) => !!(env.GITHUB_APP_ID && env.GITHUB_APP_PRIVATE_KEY);

export async function appJwt(env: GithubAppEnv, now = Date.now()): Promise<string> {
  if (!env.GITHUB_APP_ID || !env.GITHUB_APP_PRIVATE_KEY) throw new GithubAppError(503, "The Dorks GitHub App is not configured on this server");
  const iat = Math.floor(now / 1000) - 60;
  const head = b64url(enc.encode(JSON.stringify({ alg: "RS256", typ: "JWT" })));
  const claims = b64url(enc.encode(JSON.stringify({ iat, exp: iat + 600, iss: env.GITHUB_APP_ID })));
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", await signingKey(env.GITHUB_APP_PRIVATE_KEY), enc.encode(`${head}.${claims}`));
  return `${head}.${claims}.${b64url(sig)}`;
}

async function gh<T>(env: GithubAppEnv, method: string, path: string, auth: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const res = await fetch(api(env) + path, {
    method,
    headers: {
      authorization: auth,
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      "user-agent": "dorks-cloud",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  });
  if (!res.ok) throw new GithubAppError(res.status, `GitHub ${method} ${path.split("?")[0]}: ${res.status}`);
  return (await res.json()) as T;
}

export type Installation = { id: number; account: { login: string; type: string } | null; suspended_at?: string | null; repository_selection?: "all" | "selected" };

export const getInstallation = async (env: GithubAppEnv, id: number) => gh<Installation>(env, "GET", `/app/installations/${id}`, `Bearer ${await appJwt(env)}`);

// ---- installation tokens

/** The org's installation that covers `owner` (the account the App is installed on), or null. */
export async function installationFor(env: GithubAppEnv, orgId: string, owner: string) {
  return env.DB.prepare("select installation_id from github_installations where org_id = ? and lower(account_login) = lower(?) and suspended_at is null order by created_at limit 1")
    .bind(orgId, owner)
    .first<{ installation_id: number }>()
    .then((r) => r?.installation_id ?? null);
}

/**
 * A token from the org's installation that covers `repo`'s owner (1 hour; never stored; the permissions are the App's). Scoped to
 * that one repository, or with `wholeInstallation` to every repository the installation reaches: a session's token is, since
 * the agent clones and pushes other repositories of the same owner (the bridge's credential helper serves it for all of
 * github.com). Throws GithubAppError 404 when no installation of the org covers the owner.
 */
export async function mintInstallationToken(
  env: GithubAppEnv,
  orgId: string,
  repo: string,
  opts: { wholeInstallation?: boolean; signal?: AbortSignal } = {},
): Promise<{ token: string; expiresAt: number }> {
  const [owner, name] = repo.split("/");
  if (!owner || !name) throw new GithubAppError(400, "repo must be owner/name");
  const id = await installationFor(env, orgId, owner);
  if (id === null) throw new GithubAppError(404, `Install the Dorks GitHub App on ${owner} first`);
  return mintForInstallation(env, id, opts.wholeInstallation ? undefined : name, opts.signal);
}

/** A token of installation `id`, scoped to the repository `name` (of the installation's account), or to all it reaches. */
export async function mintForInstallation(env: GithubAppEnv, id: number, name?: string, signal?: AbortSignal): Promise<{ token: string; expiresAt: number }> {
  const r = await gh<{ token: string; expires_at: string }>(env, "POST", `/app/installations/${id}/access_tokens`, `Bearer ${await appJwt(env)}`, name ? { repositories: [name] } : {}, signal);
  return { token: r.token, expiresAt: Date.parse(r.expires_at) };
}

// Same precedence as the bridge's readRepoPlan. The build page needs only the path, so it never reads a plan's contents.
const VERIFICATION_PLAN_NAMES = ["verification.json"];

export async function verificationPlanPath(env: GithubAppEnv, orgId: string, repo: string, branch?: string): Promise<string | null> {
  const signal = AbortSignal.timeout(4000);
  const { token } = await mintInstallationToken(env, orgId, repo, { signal });
  const ref = branch ? `?ref=${encodeURIComponent(branch)}` : "";
  const path = `/repos/${repo.split("/").map(encodeURIComponent).join("/")}/contents/.dorks${ref}`;
  const entries = await gh<{ type: string; name: string }[]>(env, "GET", path, `Bearer ${token}`, undefined, signal).catch((error: unknown) => {
    if (error instanceof GithubAppError && error.status === 404) return [];
    throw error;
  });
  const name = VERIFICATION_PLAN_NAMES.find((name) => entries.some((e) => e.name === name && (e.type === "file" || e.type === "symlink")));
  return name ? `.dorks/${name}` : null;
}

/**
 * The paths a pull request changed (at most `max`), read with a token of the installation that sent its webhook, scoped to the
 * repository. GitHub lists up to 3000 files of a pull request, 100 a page.
 */
export async function pullRequestFiles(env: GithubAppEnv, installationId: number, repo: string, number: number, max = 1000): Promise<string[]> {
  const [owner, name] = repo.split("/");
  const { token } = await mintForInstallation(env, installationId, name);
  const out: string[] = [];
  for (let page = 1; out.length < max; page++) {
    const files = await gh<{ filename: string }[]>(env, "GET", `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/pulls/${number}/files?per_page=100&page=${page}`, `token ${token}`);
    out.push(...files.map((f) => f.filename));
    if (files.length < 100) break;
  }
  return out.slice(0, max);
}

/**
 * A token for one repository wherever the App is installed on it, whichever org asks, narrowed to `permissions` (1 hour; never
 * stored). For writes Dorks makes on its own behalf, such as filing an agent's feedback in the Dorks repository
 * (src/runtime/feedback.ts). Throws GithubAppError 404 when the App is not installed on that repository.
 */
export async function mintRepoToken(env: GithubAppEnv, repo: string, permissions: Record<string, "read" | "write">): Promise<string> {
  const [owner, name] = repo.split("/");
  if (!owner || !name) throw new GithubAppError(400, "repo must be owner/name");
  const jwt = `Bearer ${await appJwt(env)}`;
  const { id } = await gh<{ id: number }>(env, "GET", `/repos/${owner}/${name}/installation`, jwt);
  return (await gh<{ token: string }>(env, "POST", `/app/installations/${id}/access_tokens`, jwt, { repositories: [name], permissions })).token;
}

/**
 * Every repository an installation can reach (`owner/name`, at most 1000), with a token for the whole installation (never stored).
 * For the new-session menu (src/runtime/appRoutes.ts).
 */
export async function installationRepos(env: GithubAppEnv, installationId: number): Promise<string[]> {
  const { token } = await gh<{ token: string }>(env, "POST", `/app/installations/${installationId}/access_tokens`, `Bearer ${await appJwt(env)}`, {});
  const out: string[] = [];
  for (let page = 1; page <= 10; page++) {
    const r = await gh<{ repositories: { full_name: string }[]; total_count: number }>(env, "GET", `/installation/repositories?per_page=100&page=${page}`, `token ${token}`);
    out.push(...r.repositories.map((x) => x.full_name));
    if (r.repositories.length < 100 || out.length >= r.total_count) break;
  }
  return out;
}

// ---- webhooks

/** X-Hub-Signature-256 (sha256=<hex HMAC of the raw body>), compared in constant time by WebCrypto. */
export async function verifyWebhook(secret: string, body: ArrayBuffer, header: string | null): Promise<boolean> {
  const m = header?.match(/^sha256=([0-9a-f]{64})$/i);
  if (!m) return false;
  const sig = Uint8Array.from(m[1].match(/../g)!, (h) => parseInt(h, 16));
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  return crypto.subtle.verify("HMAC", key, sig, body);
}

export async function signWebhook(secret: string, body: string | Uint8Array) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return `sha256=${hex(await crypto.subtle.sign("HMAC", key, typeof body === "string" ? enc.encode(body) : body))}`;
}

// ---- linking an installation to an org

const STATE_TTL_MS = 30 * 60_000;
const stateKey = (env: GithubAppEnv) => {
  const secret = env.GITHUB_APP_CLIENT_SECRET ?? env.GITHUB_APP_WEBHOOK_SECRET;
  if (!secret) throw new GithubAppError(503, "The Dorks GitHub App is not configured on this server");
  return crypto.subtle.importKey("raw", enc.encode(`dorks-github-install-state:${secret}`), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
};

/** The install URL's `state`: which org and member asked (and, on the way to OAuth, which installation), signed, 30 minutes. */
export async function installState(env: GithubAppEnv, orgId: string, userId: string, now = Date.now(), installationId?: number, returnTo?: string | null, member = false) {
  const payload = b64url(
    enc.encode(
      JSON.stringify({
        o: orgId,
        u: userId,
        e: now + STATE_TTL_MS,
        ...(installationId ? { i: installationId } : {}),
        ...(returnTo ? { r: returnTo } : {}),
        ...(member ? { n: crypto.randomUUID() } : {}),
      }),
    ),
  );
  return `${payload}.${b64url(await crypto.subtle.sign("HMAC", await stateKey(env), enc.encode(payload)))}`;
}

export async function readState(env: GithubAppEnv, state: string, now = Date.now()): Promise<{ orgId: string; userId: string; installationId?: number; returnTo?: string; member?: boolean } | null> {
  const [payload, sig] = state.split(".");
  if (!payload || !sig) return null;
  const unb64 = (s: string) => Uint8Array.from(atob(s.replaceAll("-", "+").replaceAll("_", "/")), (ch) => ch.charCodeAt(0));
  try {
    if (!(await crypto.subtle.verify("HMAC", await stateKey(env), unb64(sig), enc.encode(payload)))) return null;
    const v = JSON.parse(new TextDecoder().decode(unb64(payload))) as { o: string; u: string; e: number; i?: number; r?: string; n?: string };
    return v.e > now ? { orgId: v.o, userId: v.u, ...(v.i ? { installationId: v.i } : {}), ...(v.r ? { returnTo: v.r } : {}), ...(v.n ? { member: true } : {}) } : null;
  } catch {
    return null;
  }
}

/** GitHub's settings page for an installation, where its owner adds or removes repositories (an organization's, or a user's own). */
export const manageUrl = (env: GithubAppEnv, inst: { id: number; account: string; accountType: string | null }) =>
  inst.accountType === "Organization" ? `${webUrl(env)}/organizations/${inst.account}/settings/installations/${inst.id}` : `${webUrl(env)}/settings/installations/${inst.id}`;

/** GitHub's authorize page for the App's OAuth client, back to /v1/github/callback. */
export const oauthUrl = (env: GithubAppEnv, state: string) => `${webUrl(env)}/login/oauth/authorize?client_id=${encodeURIComponent(env.GITHUB_APP_CLIENT_ID ?? "")}&state=${encodeURIComponent(state)}`;

/** The PKCE verifier is derived from the signed, random state with a server-only key. */
export const memberVerifier = async (env: GithubAppEnv, state: string) => b64url(await crypto.subtle.sign("HMAC", await stateKey(env), enc.encode(`github-member:${state}`)));

/**
 * Where a member authorizes the App as their own GitHub account (an expiring user grant, PKCE bound to the signed state, the account
 * picker always shown). Both round trips use it: authorizing in Settings, and the authorization that follows an install, which both
 * proves the installer can see the installation and becomes their own grant.
 */
export async function memberOAuthUrl(env: GithubAppEnv, state: string) {
  const url = new URL(oauthUrl(env, state));
  url.searchParams.set("scope", "offline_access");
  url.searchParams.set("prompt", "select_account");
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("code_challenge", b64url(await crypto.subtle.digest("SHA-256", enc.encode(await memberVerifier(env, state)))));
  return url.href;
}

async function tokenExchange(env: GithubAppEnv, grant: Record<string, string>) {
  if (!env.GITHUB_APP_CLIENT_ID || !env.GITHUB_APP_CLIENT_SECRET) throw new GithubAppError(503, "The Dorks GitHub App is not configured on this server");
  const res = await fetch(`${webUrl(env)}/login/oauth/access_token`, {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json", "user-agent": "dorks-cloud" },
    body: JSON.stringify({ client_id: env.GITHUB_APP_CLIENT_ID, client_secret: env.GITHUB_APP_CLIENT_SECRET, ...grant }),
    signal: AbortSignal.timeout(6_000),
  });
  return (await res.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; expires_in?: number; error?: string };
}

export type GithubUserGrant = { token: string; refresh: string; expiresAt: number };
export type GithubProfile = { id: number; login: string; name: string | null; type: string };
const userGrantOf = (t: Awaited<ReturnType<typeof tokenExchange>>): GithubUserGrant | null =>
  t.access_token?.startsWith("ghu_") && t.refresh_token && t.expires_in && Number.isFinite(t.expires_in) && t.expires_in >= 1
    ? { token: t.access_token, refresh: t.refresh_token, expiresAt: Date.now() + t.expires_in * 1000 }
    : null;

export async function exchangeUserGrant(env: GithubAppEnv, params: { code: string; code_verifier: string } | { grant_type: "refresh_token"; refresh_token: string }): Promise<GithubUserGrant> {
  const t = await tokenExchange(env, params);
  if (t.error === "bad_refresh_token") throw new GithubAppError(401, "GitHub revoked this authorization.");
  const grant = userGrantOf(t);
  if (!grant) throw new GithubAppError(502, "GitHub did not return an expiring user credential.");
  return grant;
}

/**
 * Redeems the code GitHub sends after an install's authorization (PKCE): its token, and the grant when it is an expiring user
 * credential that can become the installer's own (null otherwise: the install still links).
 */
export async function redeemInstallCode(env: GithubAppEnv, code: string, verifier: string): Promise<{ token: string; grant: GithubUserGrant | null }> {
  const t = await tokenExchange(env, { code, code_verifier: verifier });
  if (!t.access_token) throw new GithubAppError(400, "GitHub did not accept the sign-in code");
  return { token: t.access_token, grant: userGrantOf(t) };
}

export async function getGithubUser(env: GithubAppEnv, token: string) {
  const user = await gh<GithubProfile>(env, "GET", "/user", `Bearer ${token}`);
  if (user.type !== "User" || !Number.isSafeInteger(user.id) || !user.login) throw new GithubAppError(400, "Sign in to GitHub with a personal account.");
  return user;
}

/** Whether a user's App authorization can push to `repo` (owner/name): the App reaches it and the user has write access on GitHub. */
export async function userCanPush(env: GithubAppEnv, token: string, repo: string): Promise<boolean> {
  const r = await gh<{ permissions?: { push?: boolean } }>(env, "GET", `/repos/${repo}`, `Bearer ${token}`).catch((e) => {
    if (e instanceof GithubAppError && e.status < 500) return null;
    throw e;
  });
  return !!r?.permissions?.push;
}

const bots = new Map<string, GithubProfile>();
export async function getGithubBot(env: GithubAppEnv, token: string) {
  const login = botLogin(env);
  if (!login) return undefined;
  const key = `${api(env)}|${login}`;
  const cached = bots.get(key);
  if (cached) return cached;
  const bot = await gh<GithubProfile>(env, "GET", `/users/${encodeURIComponent(login)}`, `Bearer ${token}`).catch(() => undefined);
  if (bot?.type !== "Bot" || !Number.isSafeInteger(bot.id) || bot.login !== login) return undefined;
  bots.set(key, bot);
  return bot;
}

/** The installations a member can see on GitHub, read with their user token (redeemInstallCode). */
export async function installationsOfUser(env: GithubAppEnv, token: string): Promise<number[]> {
  const ids: number[] = [];
  for (let page = 1; page <= 5; page++) {
    const r = await gh<{ installations: { id: number }[] }>(env, "GET", `/user/installations?per_page=100&page=${page}`, `Bearer ${token}`);
    ids.push(...r.installations.map((i) => i.id));
    if (r.installations.length < 100) break;
  }
  return ids;
}

export async function linkInstallation(env: GithubAppEnv, orgId: string, inst: Installation, userId: string | null) {
  await env.DB.prepare(
    `insert into github_installations (installation_id, org_id, account_login, account_type, suspended_at, linked_by, created_at) values (?, ?, ?, ?, ?, ?, ?)
     on conflict (installation_id, org_id) do update set account_login = excluded.account_login, account_type = excluded.account_type, suspended_at = excluded.suspended_at`,
  )
    .bind(inst.id, orgId, inst.account?.login ?? "", inst.account?.type ?? null, inst.suspended_at ? Date.parse(inst.suspended_at) : null, userId, Date.now())
    .run();
}
