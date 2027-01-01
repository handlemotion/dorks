// OAuth 2.1 authorization server for Dorks' external remote MCP endpoint (/mcp).
// Implements RFC 9728 (Protected Resource Metadata), RFC 8414 (Authorization Server Metadata),
// RFC 7591 (Dynamic Client Registration), Client ID Metadata Documents, PKCE S256,
// RFC 8707 (resource indicator), rotating refresh tokens with reuse detection, and RFC 7009 revocation.
// The consent UI lives in the real React site at https://dorks.build/oauth/consent and talks to
// GET/POST /v1/oauth/mcp/consent with the user's Better Auth session cookie.
import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import { ensurePersonalOrg } from "../personal-org";
import { randomToken, sha256b64url } from "../runtime/mcpOAuthFlow";
import { session, type AppEnv } from "../session";
import { workspaceRole } from "../teams";
import { bearer, rateLimit, sha256 } from "../util";

export const MCP_PATH = "/mcp";
export const MCP_SCOPE = "workers";
const AUTHORIZE_PATH = "/oauth/mcp/authorize";
const CONSENT_API_PATH = "/v1/oauth/mcp/consent";
const TOKEN_PATH = "/oauth/mcp/token";
const REGISTER_PATH = "/oauth/mcp/register";
const REVOKE_PATH = "/oauth/mcp/revoke";
const PRM_PATH = "/.well-known/oauth-protected-resource/mcp";
const PRM_ROOT_PATH = "/.well-known/oauth-protected-resource";
const ASM_PATH = "/.well-known/oauth-authorization-server";

const CODE_TTL_MS = 10 * 60_000;
const ACCESS_TTL_S = 3600;
const REFRESH_TTL_MS = 90 * 24 * 3600_000;
const REGISTER_LIMIT = 20;
const TOKEN_LIMIT = 60;
const PKCE_CHALLENGE = /^[A-Za-z0-9_-]{43,128}$/;

export interface McpPrincipal {
  userId: string;
  userName: string;
  userEmail: string;
  orgId: string;
  orgSlug: string;
  orgName: string;
  grantId: string;
  clientName: string;
}

interface RegisteredClient {
  clientId: string;
  clientName: string;
  redirectUris: string[];
}

interface ValidatedAuthorize {
  client: RegisteredClient;
  redirectUri: string;
  codeChallenge: string;
  state: string;
  scope: string;
  resource: string;
}

export const mcpOrigin = (env: Env, requestUrl: string): string => new URL(env.BETTER_AUTH_URL || requestUrl).origin;
export const mcpResourceUrl = (env: Env, requestUrl: string): string => `${mcpOrigin(env, requestUrl)}${MCP_PATH}`;
export const webOriginOf = (env: Env): string => (env.DORKS_WEB_ORIGIN || "https://dorks.build").replace(/\/+$/, "");

export const wwwAuthenticateHeader = (env: Env, requestUrl: string, error?: string, description?: string): string => {
  const parts = [`Bearer resource_metadata="${mcpOrigin(env, requestUrl)}${PRM_PATH}"`, `scope="${MCP_SCOPE}"`];
  if (error) parts.push(`error="${error}"`);
  if (description) parts.push(`error_description="${description.replace(/"/g, "'")}"`);
  return parts.join(", ");
};

const isLoopbackHost = (host: string) => {
  const h = host.toLowerCase();
  return h === "localhost" || h === "127.0.0.1" || h === "::1" || h === "[::1]";
};

const isPrivateHost = (host: string) => {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  return (
    isLoopbackHost(h) ||
    h.endsWith(".local") ||
    h.endsWith(".internal") ||
    /^10\./.test(h) ||
    /^192\.168\./.test(h) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(h) ||
    /^169\.254\./.test(h) ||
    /^fc|^fd|^fe80:/i.test(h) ||
    h === "0.0.0.0"
  );
};

/** Valid redirect URIs: https:// everywhere, or http:// on loopback (for local CLI/dev clients). */
function isValidRedirectUri(raw: unknown): raw is string {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 512) return false;
  try {
    const u = new URL(raw);
    if (u.hash) return false;
    if (u.protocol === "https:") return true;
    if (u.protocol === "http:" && isLoopbackHost(u.hostname)) return true;
    return false;
  } catch {
    return false;
  }
}

/** Normalizes a resource URI (RFC 8707) by stripping trailing slash and fragment. */
function normalizeResource(raw: string): string | null {
  try {
    const u = new URL(raw);
    u.hash = "";
    const path = u.pathname.replace(/\/+$/, "") || "/";
    return `${u.origin}${path}`;
  } catch {
    return null;
  }
}

function matchesResource(supplied: string | null | undefined, expected: string): boolean {
  if (!supplied) return true;
  const a = normalizeResource(supplied);
  const b = normalizeResource(expected);
  return !!a && !!b && a === b;
}

/** Resolves a client from D1 (RFC 7591 DCR) or a public HTTPS Client ID Metadata Document. */
async function resolveClient(env: Env, clientId: string): Promise<RegisteredClient | null> {
  if (!clientId || clientId.length > 512) return null;
  const row = await env.DB.prepare("select client_id, client_name, redirect_uris from mcp_oauth_clients where client_id = ?")
    .bind(clientId)
    .first<{ client_id: string; client_name: string; redirect_uris: string }>();
  if (row) {
    try {
      const uris = JSON.parse(row.redirect_uris) as unknown;
      if (Array.isArray(uris)) return { clientId: row.client_id, clientName: row.client_name, redirectUris: uris.filter((u): u is string => typeof u === "string") };
    } catch {
      return null;
    }
  }
  if (clientId.startsWith("https://")) {
    try {
      const u = new URL(clientId);
      if (u.protocol !== "https:" || isPrivateHost(u.hostname) || u.pathname === "/") return null;
      const res = await fetch(u.href, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(5_000) });
      if (!res.ok) return null;
      const doc = (await res.json()) as { client_id?: unknown; client_name?: unknown; redirect_uris?: unknown };
      if (doc.client_id !== clientId || !Array.isArray(doc.redirect_uris)) return null;
      const redirectUris = doc.redirect_uris.filter(isValidRedirectUri);
      if (!redirectUris.length) return null;
      const clientName = typeof doc.client_name === "string" && doc.client_name.trim() ? doc.client_name.trim().slice(0, 80) : u.hostname;
      return { clientId, clientName, redirectUris };
    } catch {
      return null;
    }
  }
  return null;
}

const oauthError = (c: Context<AppEnv>, status: 400 | 401 | 403 | 429 | 500, error: string, error_description?: string) => {
  c.header("Cache-Control", "no-store");
  return c.json({ error, ...(error_description ? { error_description } : {}) }, status);
};

async function parseFormOrJson(req: Request): Promise<Record<string, string>> {
  const ct = (req.headers.get("content-type") ?? "").toLowerCase();
  const raw = await req.text();
  if (ct.includes("application/json")) {
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed ?? {})) {
        if (typeof v === "string") out[k] = v;
      }
      return out;
    } catch {
      return {};
    }
  }
  const params = new URLSearchParams(raw);
  const out: Record<string, string> = {};
  for (const [k, v] of params.entries()) out[k] = v;
  return out;
}

async function validateAuthorizeParams(
  c: Context<AppEnv>,
  p: {
    client_id?: string;
    redirect_uri?: string;
    response_type?: string;
    code_challenge?: string;
    code_challenge_method?: string;
    state?: string;
    scope?: string;
    resource?: string;
  },
): Promise<ValidatedAuthorize | Response> {
  const clientId = p.client_id ?? "";
  const redirectUri = p.redirect_uri ?? "";
  const responseType = p.response_type ?? "";
  const codeChallenge = p.code_challenge ?? "";
  const codeChallengeMethod = p.code_challenge_method ?? "";
  const state = p.state ?? "";
  const scope = p.scope?.trim() || MCP_SCOPE;
  const expectedResource = mcpResourceUrl(c.env, c.req.url);

  const client = await resolveClient(c.env, clientId);
  if (!client || !client.redirectUris.includes(redirectUri)) {
    return oauthError(c, 400, "invalid_client", "Unknown client_id or unregistered redirect_uri");
  }
  if (responseType !== "code") return oauthError(c, 400, "unsupported_response_type", "response_type must be code");
  if (codeChallengeMethod !== "S256" || !PKCE_CHALLENGE.test(codeChallenge)) {
    return oauthError(c, 400, "invalid_request", "PKCE S256 code_challenge is required");
  }
  if (!matchesResource(p.resource, expectedResource)) {
    return oauthError(c, 400, "invalid_target", `resource must be ${expectedResource}`);
  }
  return { client, redirectUri, codeChallenge, state, scope, resource: expectedResource };
}

/** Authenticates an incoming /mcp request using an OAuth 2.1 Bearer access token. */
export async function authenticateMcpToken(env: Env, req: Request): Promise<McpPrincipal | null> {
  const token = bearer(req);
  if (!token || token.length > 256) return null;
  const now = Date.now();
  const row = await env.DB.prepare(
    `select g.id as grant_id, g.client_name, g.user_id, g.org_id, u.name as user_name, u.email as user_email, o.slug as org_slug, o.name as org_name
     from mcp_oauth_tokens t
     join mcp_oauth_grants g on g.id = t.grant_id
     join "user" u on u.id = g.user_id
     join "organization" o on o.id = g.org_id
     where t.token_hash = ? and t.kind = 'access' and t.expires_at > ? and g.revoked_at is null`,
  )
    .bind(await sha256(token), now)
    .first<{
      grant_id: string;
      client_name: string;
      user_id: string;
      org_id: string;
      user_name: string;
      user_email: string;
      org_slug: string;
      org_name: string;
    }>();
  if (!row) return null;
  if (!(await workspaceRole(env, row.org_id, row.user_id))) return null;
  return {
    userId: row.user_id,
    userName: row.user_name || row.user_email,
    userEmail: row.user_email,
    orgId: row.org_id,
    orgSlug: row.org_slug,
    orgName: row.org_name,
    grantId: row.grant_id,
    clientName: row.client_name,
  };
}

export const mcpOAuthRoutes = new Hono<AppEnv>();

const publicCors = cors({
  origin: "*",
  allowMethods: ["GET", "POST", "OPTIONS"],
  allowHeaders: ["Content-Type", "Authorization", "MCP-Protocol-Version"],
});

mcpOAuthRoutes.use(PRM_PATH, publicCors);
mcpOAuthRoutes.use(PRM_ROOT_PATH, publicCors);
mcpOAuthRoutes.use(ASM_PATH, publicCors);
mcpOAuthRoutes.use(REGISTER_PATH, publicCors);
mcpOAuthRoutes.use(TOKEN_PATH, publicCors);
mcpOAuthRoutes.use(REVOKE_PATH, publicCors);

/** RFC 9728 Protected Resource Metadata (path-scoped and root fallback). */
const prmHandler = (c: Context<AppEnv>) => {
  const origin = mcpOrigin(c.env, c.req.url);
  c.header("Cache-Control", "public, max-age=300");
  return c.json({
    resource: `${origin}${MCP_PATH}`,
    authorization_servers: [origin],
    scopes_supported: [MCP_SCOPE],
    bearer_methods_supported: ["header"],
  });
};
mcpOAuthRoutes.get(PRM_PATH, prmHandler);
mcpOAuthRoutes.get(PRM_ROOT_PATH, prmHandler);

/** RFC 8414 Authorization Server Metadata. */
mcpOAuthRoutes.get(ASM_PATH, (c) => {
  const origin = mcpOrigin(c.env, c.req.url);
  c.header("Cache-Control", "public, max-age=300");
  return c.json({
    issuer: origin,
    authorization_endpoint: `${origin}${AUTHORIZE_PATH}`,
    token_endpoint: `${origin}${TOKEN_PATH}`,
    registration_endpoint: `${origin}${REGISTER_PATH}`,
    revocation_endpoint: `${origin}${REVOKE_PATH}`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    scopes_supported: [MCP_SCOPE],
    client_id_metadata_document_supported: true,
  });
});

/** RFC 7591 Dynamic Client Registration (public PKCE clients). */
mcpOAuthRoutes.post(REGISTER_PATH, async (c) => {
  const ip = c.req.header("cf-connecting-ip") ?? "unknown";
  if (!(await rateLimit(c.env.DB, `mcp-oauth-reg:${ip}`, REGISTER_LIMIT))) {
    return oauthError(c, 429, "slow_down", "Too many registration attempts, try again in a minute");
  }
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") return oauthError(c, 400, "invalid_client_metadata", "JSON body is required");
  if (!Array.isArray(body.redirect_uris) || body.redirect_uris.length === 0 || body.redirect_uris.length > 10) {
    return oauthError(c, 400, "invalid_redirect_uri", "redirect_uris must be a non-empty array of up to 10 URIs");
  }
  const redirectUris = body.redirect_uris.filter(isValidRedirectUri);
  if (redirectUris.length !== body.redirect_uris.length) {
    return oauthError(c, 400, "invalid_redirect_uri", "Each redirect_uri must be an https:// URL (or loopback http://)");
  }
  const clientName = typeof body.client_name === "string" && body.client_name.trim() ? body.client_name.trim().slice(0, 80) : "MCP Client";
  const clientId = `dmc_${randomToken()}`;
  const now = Date.now();
  await c.env.DB.prepare("insert into mcp_oauth_clients (client_id, client_name, redirect_uris, token_endpoint_auth_method, created_at) values (?, ?, ?, 'none', ?)")
    .bind(clientId, clientName, JSON.stringify(redirectUris), now)
    .run();
  c.header("Cache-Control", "no-store");
  return c.json(
    {
      client_id: clientId,
      client_id_issued_at: Math.floor(now / 1000),
      client_name: clientName,
      redirect_uris: redirectUris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    },
    201,
  );
});

async function userWorkspaces(env: Env, userId: string): Promise<{ id: string; name: string; personal: boolean }[]> {
  await ensurePersonalOrg(env, userId);
  const { results } = await env.DB.prepare(
    `select o.id, o.name, o."personalUserId" as personal_user_id
     from "member" m
     join "organization" o on o.id = m."organizationId"
     where m."userId" = ?
     order by case when o."personalUserId" = ? then 0 else 1 end, lower(o.name)`,
  )
    .bind(userId, userId)
    .all<{ id: string; name: string; personal_user_id: string | null }>();
  const allowed: { id: string; name: string; personal: boolean }[] = [];
  for (const row of results) {
    if (await workspaceRole(env, row.id, userId)) {
      allowed.push({ id: row.id, name: row.name, personal: row.personal_user_id === userId });
    }
  }
  return allowed;
}

/** OAuth 2.1 Authorization Endpoint: validates the request, then sends the browser to dorks.build/oauth/consent. */
mcpOAuthRoutes.get(AUTHORIZE_PATH, async (c) => {
  const checked = await validateAuthorizeParams(c, {
    client_id: c.req.query("client_id"),
    redirect_uri: c.req.query("redirect_uri"),
    response_type: c.req.query("response_type"),
    code_challenge: c.req.query("code_challenge"),
    code_challenge_method: c.req.query("code_challenge_method"),
    state: c.req.query("state"),
    scope: c.req.query("scope"),
    resource: c.req.query("resource"),
  });
  if (checked instanceof Response) return checked;
  const search = new URL(c.req.url).search;
  return c.redirect(`${webOriginOf(c.env)}/oauth/consent${search}`, 302);
});

/** Consent API (GET): returns the validated client name and the signed-in user's workspaces for dorks.build/oauth/consent. */
mcpOAuthRoutes.get(CONSENT_API_PATH, session, async (c) => {
  const checked = await validateAuthorizeParams(c, {
    client_id: c.req.query("client_id"),
    redirect_uri: c.req.query("redirect_uri"),
    response_type: c.req.query("response_type"),
    code_challenge: c.req.query("code_challenge"),
    code_challenge_method: c.req.query("code_challenge_method"),
    state: c.req.query("state"),
    scope: c.req.query("scope"),
    resource: c.req.query("resource"),
  });
  if (checked instanceof Response) return checked;

  const userId = c.get("userId");
  const orgs = await userWorkspaces(c.env, userId);
  if (!orgs.length) return oauthError(c, 403, "access_denied", "No accessible workspace found for this account");

  const activeOrgId = c.get("activeOrgId");
  const selectedOrgId = orgs.some((o) => o.id === activeOrgId) ? activeOrgId! : orgs[0]!.id;
  c.header("Cache-Control", "no-store");
  return c.json({
    clientName: checked.client.clientName,
    userEmail: c.get("user").email,
    orgs,
    selectedOrgId,
    scope: checked.scope,
  });
});

/** Consent API (POST): records approval/denial for the signed-in user and returns the callback redirectUrl. */
mcpOAuthRoutes.post(CONSENT_API_PATH, session, async (c) => {
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") return oauthError(c, 400, "invalid_request", "JSON body is required");
  const str = (k: string) => (typeof body[k] === "string" ? (body[k] as string) : undefined);

  const checked = await validateAuthorizeParams(c, {
    client_id: str("client_id"),
    redirect_uri: str("redirect_uri"),
    response_type: str("response_type"),
    code_challenge: str("code_challenge"),
    code_challenge_method: str("code_challenge_method"),
    state: str("state"),
    scope: str("scope"),
    resource: str("resource"),
  });
  if (checked instanceof Response) return checked;

  const back = new URL(checked.redirectUri);
  if (str("decision") !== "approve") {
    back.searchParams.set("error", "access_denied");
    if (checked.state) back.searchParams.set("state", checked.state);
    c.header("Cache-Control", "no-store");
    return c.json({ redirectUrl: back.href });
  }

  const userId = c.get("userId");
  const orgId = str("orgId") ?? "";
  if (!orgId || !(await workspaceRole(c.env, orgId, userId))) {
    return oauthError(c, 403, "access_denied", "You do not have access to that workspace");
  }

  const code = `dmk_${randomToken()}`;
  const now = Date.now();
  await c.env.DB.batch([
    c.env.DB.prepare("delete from mcp_oauth_codes where expires_at < ?").bind(now - CODE_TTL_MS),
    c.env.DB.prepare(
      `insert into mcp_oauth_codes (code_hash, client_id, client_name, user_id, org_id, redirect_uri, code_challenge, resource, scope, expires_at, created_at)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(await sha256(code), checked.client.clientId, checked.client.clientName, userId, orgId, checked.redirectUri, checked.codeChallenge, checked.resource, checked.scope, now + CODE_TTL_MS, now),
  ]);

  back.searchParams.set("code", code);
  if (checked.state) back.searchParams.set("state", checked.state);
  c.header("Cache-Control", "no-store");
  return c.json({ redirectUrl: back.href });
});

async function issueTokenPair(env: Env, grantId: string, scope: string, now: number) {
  const accessToken = `dma_${randomToken()}`;
  const refreshToken = `dmr_${randomToken()}`;
  await env.DB.batch([
    env.DB.prepare("insert into mcp_oauth_tokens (token_hash, grant_id, kind, expires_at, created_at) values (?, ?, 'access', ?, ?)").bind(
      await sha256(accessToken),
      grantId,
      now + ACCESS_TTL_S * 1000,
      now,
    ),
    env.DB.prepare("insert into mcp_oauth_tokens (token_hash, grant_id, kind, expires_at, created_at) values (?, ?, 'refresh', ?, ?)").bind(
      await sha256(refreshToken),
      grantId,
      now + REFRESH_TTL_MS,
      now,
    ),
  ]);
  return {
    access_token: accessToken,
    token_type: "Bearer",
    expires_in: ACCESS_TTL_S,
    refresh_token: refreshToken,
    scope,
  };
}

/** OAuth 2.1 Token Endpoint: authorization_code (PKCE S256) and rotating refresh_token. */
mcpOAuthRoutes.post(TOKEN_PATH, async (c) => {
  const ip = c.req.header("cf-connecting-ip") ?? "unknown";
  if (!(await rateLimit(c.env.DB, `mcp-oauth-tok:${ip}`, TOKEN_LIMIT))) {
    return oauthError(c, 429, "slow_down", "Too many token requests, try again in a minute");
  }
  const f = await parseFormOrJson(c.req.raw);
  if (!f.client_id) {
    const basic = c.req.header("authorization")?.match(/^Basic\s+(.+)$/i)?.[1];
    if (basic) {
      try {
        const decoded = atob(basic);
        const colon = decoded.indexOf(":");
        if (colon > 0) f.client_id = decodeURIComponent(decoded.slice(0, colon));
      } catch {}
    }
  }
  const expectedResource = mcpResourceUrl(c.env, c.req.url);
  if (f.resource && !matchesResource(f.resource, expectedResource)) {
    return oauthError(c, 400, "invalid_target", `resource must be ${expectedResource}`);
  }
  const now = Date.now();

  if (f.grant_type === "authorization_code") {
    const code = f.code ?? "";
    const clientId = f.client_id ?? "";
    const redirectUri = f.redirect_uri ?? "";
    const codeVerifier = f.code_verifier ?? "";
    if (!code || !clientId || !redirectUri || !codeVerifier) {
      return oauthError(c, 400, "invalid_request", "code, client_id, redirect_uri, and code_verifier are required");
    }
    const row = await c.env.DB.prepare(
      `update mcp_oauth_codes set used_at = ?
       where code_hash = ? and used_at is null and expires_at > ?
       returning client_id, client_name, user_id, org_id, redirect_uri, code_challenge, resource, scope`,
    )
      .bind(now, await sha256(code), now)
      .first<{
        client_id: string;
        client_name: string;
        user_id: string;
        org_id: string;
        redirect_uri: string;
        code_challenge: string;
        resource: string;
        scope: string;
      }>();
    if (!row || row.client_id !== clientId || row.redirect_uri !== redirectUri) {
      return oauthError(c, 400, "invalid_grant", "Authorization code is invalid or expired");
    }
    if ((await sha256b64url(codeVerifier)) !== row.code_challenge) {
      return oauthError(c, 400, "invalid_grant", "PKCE verification failed");
    }
    if (!(await workspaceRole(c.env, row.org_id, row.user_id))) {
      return oauthError(c, 403, "access_denied", "Workspace access is no longer active");
    }
    const grantId = `dmg_${randomToken()}`;
    await c.env.DB.prepare("insert into mcp_oauth_grants (id, client_id, client_name, user_id, org_id, resource, scope, created_at) values (?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(grantId, row.client_id, row.client_name, row.user_id, row.org_id, row.resource, row.scope, now)
      .run();
    const tokens = await issueTokenPair(c.env, grantId, row.scope, now);
    c.header("Cache-Control", "no-store");
    return c.json(tokens);
  }

  if (f.grant_type === "refresh_token") {
    const refreshToken = f.refresh_token ?? "";
    const clientId = f.client_id ?? "";
    if (!refreshToken || !clientId) {
      return oauthError(c, 400, "invalid_request", "refresh_token and client_id are required");
    }
    const hash = await sha256(refreshToken);
    const row = await c.env.DB.prepare(
      `select t.grant_id, t.expires_at, t.used_at, g.client_id, g.user_id, g.org_id, g.scope, g.revoked_at
       from mcp_oauth_tokens t
       join mcp_oauth_grants g on g.id = t.grant_id
       where t.token_hash = ? and t.kind = 'refresh'`,
    )
      .bind(hash)
      .first<{
        grant_id: string;
        expires_at: number;
        used_at: number | null;
        client_id: string;
        user_id: string;
        org_id: string;
        scope: string;
        revoked_at: number | null;
      }>();
    if (!row || row.client_id !== clientId || row.revoked_at !== null || row.expires_at <= now) {
      return oauthError(c, 400, "invalid_grant", "Refresh token is invalid or expired");
    }
    if (row.used_at !== null) {
      await c.env.DB.prepare("update mcp_oauth_grants set revoked_at = ? where id = ?").bind(now, row.grant_id).run();
      return oauthError(c, 400, "invalid_grant", "Refresh token was already used; grant revoked");
    }
    const burned = await c.env.DB.prepare("update mcp_oauth_tokens set used_at = ? where token_hash = ? and used_at is null").bind(now, hash).run();
    if (burned.meta.changes !== 1) {
      await c.env.DB.prepare("update mcp_oauth_grants set revoked_at = ? where id = ?").bind(now, row.grant_id).run();
      return oauthError(c, 400, "invalid_grant", "Refresh token was already used; grant revoked");
    }
    if (!(await workspaceRole(c.env, row.org_id, row.user_id))) {
      return oauthError(c, 403, "access_denied", "Workspace access is no longer active");
    }
    const tokens = await issueTokenPair(c.env, row.grant_id, row.scope, now);
    c.header("Cache-Control", "no-store");
    return c.json(tokens);
  }

  return oauthError(c, 400, "unsupported_grant_type", "grant_type must be authorization_code or refresh_token");
});

/** RFC 7009 Token Revocation: revokes the token's grant so both access and refresh tokens stop working. */
mcpOAuthRoutes.post(REVOKE_PATH, async (c) => {
  const f = await parseFormOrJson(c.req.raw);
  const token = f.token ?? "";
  if (token) {
    const row = await c.env.DB.prepare("select grant_id from mcp_oauth_tokens where token_hash = ?")
      .bind(await sha256(token))
      .first<{ grant_id: string }>();
    if (row) {
      await c.env.DB.prepare("update mcp_oauth_grants set revoked_at = ? where id = ? and revoked_at is null").bind(Date.now(), row.grant_id).run();
    }
  }
  c.header("Cache-Control", "no-store");
  return c.json({});
});
