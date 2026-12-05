import { personalOrgId } from "../personal-org";
import { openOrg, sealOrg } from "../runtime/secrets";
import { exchangeUserGrant, getGithubUser, GithubAppError, type GithubAppEnv, type GithubUserGrant } from "./app";

const PURPOSE = "github-member";
const REFRESH_MARGIN_MS = 6 * 60_000;
const REFRESH_LEASE_MS = 12_000;

type Profile = { id: number; login: string; name: string | null };
type Grant = GithubUserGrant & { profile: Profile };
type Row = { grant_enc: string };
const reconnect = () => new GithubAppError(412, "Connect your GitHub account in Settings › Organization to use your name for commits and pull requests.");

export async function saveMemberGrant(env: GithubAppEnv, orgId: string, userId: string, code: string, verifier: string): Promise<string> {
  const tokens = await exchangeUserGrant(env, { code, code_verifier: verifier });
  return storeGrant(env, orgId, userId, tokens, await getGithubUser(env, tokens.token));
}

/**
 * The installer's authorization from an install becomes their own GitHub account (in their personal workspace), so they need no
 * second round trip: unless they already authorized another GitHub account, which stays. -> the login their sessions now use, and
 * whether it was saved now.
 */
export async function adoptInstallerGrant(env: GithubAppEnv, userId: string, tokens: GithubUserGrant): Promise<{ account: string | null; saved: boolean }> {
  const own = await personalOrgId(env.DB, userId);
  if (!own) return { account: null, saved: false };
  const profile = await getGithubUser(env, tokens.token);
  const current = await memberLogin(env, own, userId);
  if (current && current.toLowerCase() !== profile.login.toLowerCase()) return { account: current, saved: false };
  return { account: await storeGrant(env, own, userId, tokens, profile), saved: true };
}

async function storeGrant(env: GithubAppEnv, orgId: string, userId: string, tokens: GithubUserGrant, profile: Profile): Promise<string> {
  const sealed = await sealOrg(env, orgId, PURPOSE, JSON.stringify({ ...tokens, profile }));
  await env.DB.prepare(
    `insert into github_member_auth (org_id, user_id, login, grant_enc) values (?, ?, ?, ?)
     on conflict (org_id) do update set user_id = excluded.user_id, login = excluded.login, grant_enc = excluded.grant_enc, refresh_until = 0`,
  )
    .bind(orgId, userId, profile.login, sealed)
    .run();
  return profile.login;
}

export const personalOwner = (env: GithubAppEnv, orgId: string) =>
  env.DB.prepare('select "personalUserId" as id from "organization" where id = ?')
    .bind(orgId)
    .first<{ id: string | null }>()
    .then((row) => row?.id ?? null);

export const memberLogin = (env: GithubAppEnv, orgId: string, userId: string) =>
  env.DB.prepare("select login from github_member_auth where org_id = ? and user_id = ?")
    .bind(orgId, userId)
    .first<{ login: string }>()
    .then((row) => row?.login ?? null);

async function readGrant(env: GithubAppEnv, orgId: string, row: Row): Promise<Grant> {
  return JSON.parse(await openOrg(env, orgId, PURPOSE, row.grant_enc)) as Grant;
}

export async function memberGrant(env: GithubAppEnv, orgId: string, userId: string): Promise<Grant> {
  const read = () => env.DB.prepare("select grant_enc from github_member_auth where org_id = ? and user_id = ?").bind(orgId, userId).first<Row>();
  const row = await read();
  if (!row) throw reconnect();
  const grant = await readGrant(env, orgId, row);
  const now = Date.now();
  if (grant.expiresAt > now + REFRESH_MARGIN_MS) return grant;

  // GitHub rotates the refresh token. Only the holder of this D1 lease can exchange it.
  const lease = now + REFRESH_LEASE_MS;
  const acquired = await env.DB.prepare("update github_member_auth set refresh_until = ? where org_id = ? and user_id = ? and grant_enc = ? and refresh_until <= ?")
    .bind(lease, orgId, userId, row.grant_enc, now)
    .run();
  if (!acquired.meta.changes) {
    for (const until = now + 7_000; Date.now() < until;) {
      await new Promise((resolve) => setTimeout(resolve, 200));
      const next = await read();
      if (!next) throw reconnect();
      if (next.grant_enc !== row.grant_enc) return readGrant(env, orgId, next);
    }
    throw new GithubAppError(503, "Your GitHub connection is refreshing. Try again in a moment.");
  }

  try {
    const refreshed = { ...(await exchangeUserGrant(env, { grant_type: "refresh_token", refresh_token: grant.refresh })), profile: grant.profile };
    const sealed = await sealOrg(env, orgId, PURPOSE, JSON.stringify(refreshed));
    const saved = await env.DB.prepare("update github_member_auth set grant_enc = ?, refresh_until = 0 where org_id = ? and user_id = ? and grant_enc = ? and refresh_until = ?")
      .bind(sealed, orgId, userId, row.grant_enc, lease)
      .run();
    if (saved.meta.changes) return refreshed;
    const next = await read();
    if (next) return readGrant(env, orgId, next);
    throw reconnect();
  } catch (e) {
    if (e instanceof GithubAppError && e.status === 401) {
      await env.DB.prepare("delete from github_member_auth where org_id = ? and user_id = ? and grant_enc = ? and refresh_until = ?").bind(orgId, userId, row.grant_enc, lease).run();
      throw reconnect();
    }
    throw e;
  } finally {
    await env.DB.prepare("update github_member_auth set refresh_until = 0 where org_id = ? and user_id = ? and grant_enc = ? and refresh_until = ?").bind(orgId, userId, row.grant_enc, lease).run();
  }
}

/** Why a member's team repository session cannot start or configure: it commits and opens PRs only as them, never as the bot. */
export const CONNECT_GITHUB = "Authorize your GitHub account in Settings › Organization so your sessions commit and open pull requests as you.";

/** Whether a member has authorized their own GitHub account (saved in their personal workspace), without refreshing it. */
export async function hasOwnGithub(env: GithubAppEnv, userId: string): Promise<boolean> {
  const own = await personalOrgId(env.DB, userId);
  return !!own && !!(await memberLogin(env, own, userId));
}

/**
 * A member's own GitHub authorization, which lives in their personal workspace, for their sessions in a team: null when they have
 * none (never authorized, or GitHub revoked it).
 */
export async function ownGrant(env: GithubAppEnv, userId: string): Promise<Grant | null> {
  const own = await personalOrgId(env.DB, userId);
  if (!own || !(await memberLogin(env, own, userId))) return null;
  try {
    return await memberGrant(env, own, userId);
  } catch (e) {
    if (e instanceof GithubAppError && e.status === 412) return null;
    throw e;
  }
}

export function gitCommitEnv(profile: Profile) {
  const name = profile.name?.trim() || profile.login;
  const email = `${profile.id}+${profile.login}@users.noreply.github.com`;
  return { GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email };
}
