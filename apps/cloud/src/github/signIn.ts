// Sign in with GitHub (Better Auth's `github` provider, src/auth.ts) through the Dorks Agents App's own OAuth client, so signing in
// also authorizes the member's GitHub account for their sessions: the App's user token (expiring, with a refresh token) becomes their
// own grant (src/github/member.ts), sealed in their personal workspace, and Better Auth's account row keeps no token. Better Auth
// binds the round trip to the browser that started it (its signed state cookie and PKCE), so a code only signs in whoever asked.
import { ensurePersonalOrg } from "../personal-org";
import { getGithubUser, GithubAppError, type GithubAppEnv } from "./app";
import { adoptGrant } from "./member";

const api = (env: GithubAppEnv) => (env.GITHUB_API_URL ?? "https://api.github.com").replace(/\/$/, "");

/** Better Auth's options for the `github` provider: the App's client, GitHub's account picker, and `githubUserInfo`. */
export function githubSignIn(env: Env) {
  const e = env as GithubAppEnv;
  if (!e.GITHUB_APP_CLIENT_ID || !e.GITHUB_APP_CLIENT_SECRET) return undefined;
  return {
    clientId: e.GITHUB_APP_CLIENT_ID,
    clientSecret: e.GITHUB_APP_CLIENT_SECRET,
    // A GitHub App's authorization has no scopes: what it may do is the App's permissions (Email addresses: read).
    disableDefaultScope: true,
    prompt: "select_account" as const,
    getUserInfo: (token: { accessToken?: string }) => githubUserInfo(e, token.accessToken),
  };
}

/**
 * The person signing in: a personal GitHub account (an organization or bot cannot sign in), with the primary email GitHub verified.
 * Better Auth links it to an existing Dorks account only when that email is verified on both sides; an account without a verified
 * email signs up on its own, under GitHub's private noreply address.
 */
export async function githubUserInfo(env: GithubAppEnv, token: string | undefined) {
  if (!token) return null;
  const profile = await getGithubUser(env, token).catch((e: unknown) => {
    if (e instanceof GithubAppError) return null;
    throw e;
  });
  if (!profile) return null;
  const res = await fetch(`${api(env)}/user/emails`, {
    headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "dorks-cloud" },
  });
  const emails = res.ok ? ((await res.json()) as { email: string; primary: boolean; verified: boolean }[]) : [];
  const primary = emails.find((m) => m.primary && m.verified);
  const p = profile as typeof profile & { avatar_url?: string };
  return {
    user: {
      name: profile.name || profile.login,
      email: primary?.email ?? `${profile.id}+${profile.login}@users.noreply.github.com`,
      ...(p.avatar_url ? { image: p.avatar_url } : {}),
      emailVerified: !!primary,
    },
    data: profile as never,
  };
}

type AccountRow = { id: string; providerId: string; userId: string; accessToken?: string | null; refreshToken?: string | null; accessTokenExpiresAt?: Date | string | number | null };

/**
 * Better Auth's `account` create and update hooks: a GitHub sign-in's token becomes the member's own GitHub grant (unless they
 * already authorized another GitHub account, which stays), then leaves the account row, so the only copy is the sealed one.
 * Never fails the sign-in: the member can still authorize from Settings.
 */
export async function adoptGithubSignIn(env: Env, account: AccountRow) {
  if (account.providerId !== "github" || !account.accessToken) return;
  const e = env as GithubAppEnv;
  try {
    const expiresAt = account.accessTokenExpiresAt ? new Date(account.accessTokenExpiresAt).getTime() : NaN;
    if (account.accessToken.startsWith("ghu_") && account.refreshToken && Number.isFinite(expiresAt)) {
      const own = await ensurePersonalOrg(env, account.userId);
      const { saved } = await adoptGrant(e, account.userId, { token: account.accessToken, refresh: account.refreshToken, expiresAt });
      // Loaded here: the session runtime is not part of signing in (and imports back into auth's graph).
      if (saved) await (await import("../runtime/github")).reloadGithubIdentity(e, own, account.userId).catch(() => console.error("github: could not reload session identities"));
    }
  } catch (err) {
    console.error("github: could not save the account from sign-in", err instanceof Error ? err.message : err);
  } finally {
    await env.DB.prepare('update "account" set "accessToken" = null, "refreshToken" = null where "id" = ?').bind(account.id).run();
  }
}
