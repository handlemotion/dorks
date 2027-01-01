// OAuth 2.1 authorization server for Dorks' external remote MCP endpoint (/mcp).
// Implements RFC 9728 (Protected Resource Metadata), RFC 8414 (Authorization Server Metadata),
// RFC 7591 (Dynamic Client Registration), Client ID Metadata Documents, PKCE S256,
// RFC 8707 (resource indicator), rotating refresh tokens with reuse detection, and RFC 7009 revocation.
import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import { getAuth } from "../auth";
import { ensurePersonalOrg } from "../personal-org";
import { randomToken, sha256b64url } from "../runtime/mcpOAuthFlow";
import type { AppEnv } from "../session";
import { workspaceRole } from "../teams";
import { bearer, rateLimit, sha256 } from "../util";

export const MCP_PATH = "/mcp";
export const MCP_SCOPE = "workers";
const AUTHORIZE_PATH = "/oauth/mcp/authorize";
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
const CSRF_COOKIE = "dorks_mcp_csrf";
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

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

function readCookie(req: Request, name: string): string | null {
  const header = req.headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === name) return decodeURIComponent(part.slice(eq + 1).trim());
  }
  return null;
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
  // Client ID Metadata Document (MCP 2025-11-25 / 2026-07-28): a public https:// URL whose JSON repeats client_id and redirect_uris.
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
  // Re-verify active workspace access so removed team members or downgraded orgs lose access immediately.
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

function renderConsentPage(opts: {
  clientName: string;
  userEmail: string;
  orgs: { id: string; name: string; personal: boolean }[];
  selectedOrgId: string;
  csrf: string;
  hidden: Record<string, string>;
}): string {
  const h = escapeHtml;
  const hiddenInputs = Object.entries(opts.hidden)
    .map(([k, v]) => `<input type="hidden" name="${h(k)}" value="${h(v)}">`)
    .join("\n      ");
  const selectedOrg = opts.orgs.find((o) => o.id === opts.selectedOrgId) ?? opts.orgs[0];
  const monogram = (selectedOrg?.name?.trim()?.[0] ?? "D").toUpperCase();

  const workspaceRow =
    opts.orgs.length > 1
      ? `<div class="row row-select">
          <svg class="row-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M2.5 13.5h11M4 13.5V4.25A1.25 1.25 0 0 1 5.25 3h5.5A1.25 1.25 0 0 1 12 4.25v9.25M6.75 6h2.5M6.75 8.75h2.5M6.75 13.5v-2.25h2.5v2.25"/>
          </svg>
          <select name="org_id" aria-label="Select workspace" class="select">
            ${opts.orgs.map((o) => `<option value="${h(o.id)}"${o.id === opts.selectedOrgId ? " selected" : ""}>${h(o.name)}${o.personal ? " (Personal)" : ""}</option>`).join("\n            ")}
          </select>
          <svg class="chevron" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M5 6.5 8 3.5l3 3M5 9.5l3 3 3-3"/>
          </svg>
        </div>`
      : `<input type="hidden" name="org_id" value="${h(opts.selectedOrgId)}">
        <div class="row">
          <div class="row-main">
            <span class="badge" aria-hidden="true">${h(monogram)}</span>
            <span class="row-title">${h(selectedOrg?.name ?? "Personal")}</span>
          </div>
          <span class="row-value">${selectedOrg?.personal ? "Personal" : "Workspace"}</span>
        </div>`;

  const scopes = [
    {
      label: "Start, message, stop, and archive workers",
      icon: `<rect x="2.25" y="3.25" width="11.5" height="9.5" rx="2"/><path d="m5 6.5 2 1.5-2 1.5M8.5 9.5h2.5"/>`,
    },
    {
      label: "Read worker status, transcripts, and answers",
      icon: `<path d="M3.5 3.25h9a1.25 1.25 0 0 1 1.25 1.25v7a1.25 1.25 0 0 1-1.25 1.25h-9A1.25 1.25 0 0 1 2.25 11.5v-7A1.25 1.25 0 0 1 3.5 3.25Z"/><path d="M5 6.5h6M5 9.25h4"/>`,
    },
    {
      label: "List repositories and check live PR status",
      icon: `<circle cx="4.5" cy="4" r="1.5"/><circle cx="4.5" cy="12" r="1.5"/><circle cx="11.5" cy="12" r="1.5"/><path d="M4.5 5.5v5M11.5 10.5V7a2.5 2.5 0 0 0-2.5-2.5H7.5"/>`,
    },
    {
      label: "Stay connected when you are away",
      icon: `<path d="M13 8a5 5 0 1 1-1.35-3.42"/><path d="M13 2.75v2.75h-2.75"/>`,
    },
  ];

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${h(opts.clientName)} access request — Dorks</title>
  <style>
    :root {
      color-scheme: light dark;
      --bg: #ffffff;
      --fg: #171717;
      --muted: #595959;
      --island: #fafafa;
      --island-border: rgba(0, 0, 0, 0.075);
      --divider: rgba(0, 0, 0, 0.07);
      --badge-bg: rgba(0, 0, 0, 0.06);
      --badge-fg: #404040;
      --btn-bg: #171717;
      --btn-fg: #ffffff;
      --btn-hover: #2e2e2e;
      --btn-sec-bg: #ffffff;
      --btn-sec-border: rgba(0, 0, 0, 0.12);
      --btn-sec-hover: #f5f5f5;
      --ring: #3b6be8;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --bg: oklch(0.19 0 0);
        --fg: oklch(0.95 0 0);
        --muted: oklch(0.71 0 0);
        --island: oklch(0.255 0 0);
        --island-border: rgba(255, 255, 255, 0.08);
        --divider: rgba(255, 255, 255, 0.075);
        --badge-bg: rgba(255, 255, 255, 0.09);
        --badge-fg: oklch(0.88 0 0);
        --btn-bg: oklch(0.95 0 0);
        --btn-fg: oklch(0.17 0 0);
        --btn-hover: oklch(0.87 0 0);
        --btn-sec-bg: oklch(0.235 0 0);
        --btn-sec-border: rgba(255, 255, 255, 0.1);
        --btn-sec-hover: oklch(0.285 0 0);
      }
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100dvh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 24px 16px;
      background: var(--bg);
      color: var(--fg);
      font: 400 13px/20px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      -webkit-font-smoothing: antialiased;
    }
    .shell {
      width: 100%;
      max-width: 380px;
      display: flex;
      flex-direction: column;
      gap: 28px;
      padding-bottom: 40px;
    }
    .header {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 4px;
      text-align: center;
    }
    h1 {
      margin: 0;
      font-size: 20px;
      line-height: 28px;
      font-weight: 500;
      letter-spacing: -0.02em;
    }
    .sub {
      margin: 0;
      color: var(--muted);
      font-size: 13px;
      line-height: 20px;
    }
    .form {
      display: flex;
      flex-direction: column;
      gap: 28px;
    }
    .sections {
      display: flex;
      flex-direction: column;
      gap: 20px;
    }
    .section {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .section-label {
      padding: 0 4px;
      font-size: 12px;
      line-height: 16px;
      font-weight: 400;
      color: var(--muted);
    }
    .island {
      display: flex;
      flex-direction: column;
      overflow: hidden;
      border-radius: 12px;
      border: 1px solid var(--island-border);
      background: var(--island);
    }
    .row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      min-height: 44px;
      padding: 10px 14px;
    }
    .row + .row {
      border-top: 1px solid var(--divider);
    }
    .row-main {
      display: flex;
      align-items: center;
      gap: 10px;
      min-width: 0;
    }
    .row-title {
      font-size: 13px;
      font-weight: 500;
      color: var(--fg);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .row-label {
      font-size: 13px;
      color: var(--fg);
      flex-shrink: 0;
    }
    .row-value {
      font-size: 13px;
      color: var(--muted);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .row-select {
      position: relative;
      padding: 0 14px;
      gap: 10px;
    }
    .badge {
      width: 22px;
      height: 22px;
      border-radius: 6px;
      background: var(--badge-bg);
      color: var(--badge-fg);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 11px;
      font-weight: 500;
      flex-shrink: 0;
    }
    .row-icon {
      width: 16px;
      height: 16px;
      color: var(--muted);
      flex-shrink: 0;
    }
    .select {
      appearance: none;
      -webkit-appearance: none;
      width: 100%;
      min-height: 44px;
      padding: 0 24px 0 0;
      border: 0;
      background: transparent;
      color: var(--fg);
      font: 500 13px/20px inherit;
      cursor: pointer;
      outline: none;
    }
    .select option {
      background: var(--island);
      color: var(--fg);
    }
    .row-select:focus-within {
      outline: 2px solid var(--ring);
      outline-offset: -2px;
      border-radius: 12px 12px 0 0;
    }
    .chevron {
      position: absolute;
      right: 12px;
      width: 15px;
      height: 15px;
      color: var(--muted);
      pointer-events: none;
    }
    .scopes {
      margin: 0;
      padding: 12px 14px;
      list-style: none;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .scope-item {
      display: flex;
      align-items: center;
      gap: 10px;
      font-size: 13px;
      line-height: 20px;
      color: var(--fg);
    }
    .scope-icon {
      width: 16px;
      height: 16px;
      flex-shrink: 0;
      color: var(--muted);
    }
    .actions {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 12px;
    }
    button {
      height: 36px;
      padding: 0 14px;
      border-radius: 8px;
      border: 1px solid transparent;
      font: 500 13px/1 inherit;
      cursor: pointer;
      transition: background-color 140ms ease, border-color 140ms ease;
    }
    button:focus-visible {
      outline: 2px solid var(--ring);
      outline-offset: 2px;
    }
    .primary {
      background: var(--btn-bg);
      color: var(--btn-fg);
    }
    .primary:hover {
      background: var(--btn-hover);
    }
    .secondary {
      background: var(--btn-sec-bg);
      color: var(--fg);
      border-color: var(--btn-sec-border);
    }
    .secondary:hover {
      background: var(--btn-sec-hover);
    }
  </style>
</head>
<body>
  <main class="shell">
    <div class="header">
      <h1>${h(opts.clientName)} access request</h1>
      <p class="sub">${h(opts.clientName)} is requesting access to your Dorks workspace</p>
    </div>
    <form method="post" action="${AUTHORIZE_PATH}" class="form">
      <input type="hidden" name="csrf" value="${h(opts.csrf)}">
      ${hiddenInputs}
      <div class="sections">
        <section class="section">
          <span class="section-label">${opts.orgs.length > 1 ? "Select workspace" : "Workspace"}</span>
          <div class="island">
            ${workspaceRow}
            <div class="row">
              <span class="row-label">Account</span>
              <span class="row-value">${h(opts.userEmail)}</span>
            </div>
          </div>
        </section>
        <section class="section">
          <span class="section-label">Workspace scopes</span>
          <div class="island">
            <ul class="scopes">
              ${scopes
                .map(
                  (s) => `<li class="scope-item">
                <svg class="scope-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${s.icon}</svg>
                <span>${h(s.label)}</span>
              </li>`,
                )
                .join("\n              ")}
            </ul>
          </div>
        </section>
      </div>
      <div class="actions">
        <button type="submit" name="decision" value="deny" class="secondary">Cancel</button>
        <button type="submit" name="decision" value="approve" class="primary">Confirm</button>
      </div>
    </form>
  </main>
</body>
</html>`;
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

/** DEV-only preview of the OAuth consent page for visual checks without signing in. */
mcpOAuthRoutes.get("/v1/dev/mcp/consent-preview", (c) => {
  if (c.env.DEV !== "1") return c.json({ error: { code: "not_found", message: "Not found" } }, 404);
  return c.html(
    renderConsentPage({
      clientName: c.req.query("client") || "Eevee",
      userEmail: "rodrigo@handlemotion.com",
      orgs: [
        { id: "org_hm", name: "Handlemotion", personal: false },
        { id: "org_p", name: "Rodrigo", personal: true },
      ],
      selectedOrgId: "org_hm",
      csrf: "preview",
      hidden: {},
    }),
  );
});

/** OAuth 2.1 Authorization Endpoint (GET): sign in via dorks.build if needed, then render workspace consent. */
mcpOAuthRoutes.get(AUTHORIZE_PATH, async (c) => {
  const clientId = c.req.query("client_id") ?? "";
  const redirectUri = c.req.query("redirect_uri") ?? "";
  const responseType = c.req.query("response_type") ?? "";
  const codeChallenge = c.req.query("code_challenge") ?? "";
  const codeChallengeMethod = c.req.query("code_challenge_method") ?? "";
  const state = c.req.query("state") ?? "";
  const scope = c.req.query("scope")?.trim() || MCP_SCOPE;
  const resource = c.req.query("resource") ?? "";

  const client = await resolveClient(c.env, clientId);
  if (!client || !client.redirectUris.includes(redirectUri)) {
    return oauthError(c, 400, "invalid_client", "Unknown client_id or unregistered redirect_uri");
  }
  if (responseType !== "code") return oauthError(c, 400, "unsupported_response_type", "response_type must be code");
  if (codeChallengeMethod !== "S256" || !PKCE_CHALLENGE.test(codeChallenge)) {
    return oauthError(c, 400, "invalid_request", "PKCE S256 code_challenge is required");
  }
  const expectedResource = mcpResourceUrl(c.env, c.req.url);
  if (!matchesResource(resource, expectedResource)) {
    return oauthError(c, 400, "invalid_target", `resource must be ${expectedResource}`);
  }

  const sess = await getAuth(c.env).api.getSession({ headers: c.req.raw.headers });
  if (!sess) {
    const reqUrl = new URL(c.req.url);
    const returnUrl = `${mcpOrigin(c.env, c.req.url)}${AUTHORIZE_PATH}${reqUrl.search}`;
    const loginUrl = `${webOriginOf(c.env)}/login?next=${encodeURIComponent(returnUrl)}`;
    return c.redirect(loginUrl, 302);
  }

  const orgs = await userWorkspaces(c.env, sess.user.id);
  if (!orgs.length) return oauthError(c, 403, "access_denied", "No accessible workspace found for this account");

  const activeOrgId = (sess.session as { activeOrganizationId?: string | null }).activeOrganizationId ?? null;
  const selectedOrgId = orgs.some((o) => o.id === activeOrgId) ? activeOrgId! : orgs[0]!.id;
  const csrf = randomToken();
  const secure = new URL(mcpOrigin(c.env, c.req.url)).protocol === "https:";
  c.header("Set-Cookie", `${CSRF_COOKIE}=${csrf}; HttpOnly; SameSite=Lax; Path=${AUTHORIZE_PATH}; Max-Age=600${secure ? "; Secure" : ""}`);
  c.header("Cache-Control", "no-store");
  c.header("X-Frame-Options", "DENY");
  // Omit `form-action`: Chromium enforces `form-action` on 302 redirects from POST form submissions, which blocks OAuth callback redirects to external redirect_uris.
  c.header("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'");

  return c.html(
    renderConsentPage({
      clientName: client.clientName,
      userEmail: sess.user.email,
      orgs,
      selectedOrgId,
      csrf,
      hidden: {
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: responseType,
        code_challenge: codeChallenge,
        code_challenge_method: codeChallengeMethod,
        state,
        scope,
        resource: resource || expectedResource,
      },
    }),
  );
});

/** OAuth 2.1 Authorization Endpoint (POST): verifies consent + CSRF, issues single-use authorization code. */
mcpOAuthRoutes.post(AUTHORIZE_PATH, async (c) => {
  const form = await parseFormOrJson(c.req.raw);
  const csrfCookie = readCookie(c.req.raw, CSRF_COOKIE);
  if (!csrfCookie || !form.csrf || form.csrf !== csrfCookie) {
    return oauthError(c, 400, "invalid_request", "Invalid or expired consent session. Please try connecting again.");
  }

  const clientId = form.client_id ?? "";
  const redirectUri = form.redirect_uri ?? "";
  const codeChallenge = form.code_challenge ?? "";
  const codeChallengeMethod = form.code_challenge_method ?? "";
  const state = form.state ?? "";
  const scope = form.scope?.trim() || MCP_SCOPE;
  const expectedResource = mcpResourceUrl(c.env, c.req.url);
  const resource = form.resource || expectedResource;

  const client = await resolveClient(c.env, clientId);
  if (!client || !client.redirectUris.includes(redirectUri)) {
    return oauthError(c, 400, "invalid_client", "Unknown client_id or unregistered redirect_uri");
  }
  if (form.response_type !== "code" || codeChallengeMethod !== "S256" || !PKCE_CHALLENGE.test(codeChallenge)) {
    return oauthError(c, 400, "invalid_request", "PKCE S256 code_challenge is required");
  }
  if (!matchesResource(resource, expectedResource)) {
    return oauthError(c, 400, "invalid_target", `resource must be ${expectedResource}`);
  }

  const back = new URL(redirectUri);
  if (form.decision !== "approve") {
    back.searchParams.set("error", "access_denied");
    if (state) back.searchParams.set("state", state);
    return c.redirect(back.href, 302);
  }

  const sess = await getAuth(c.env).api.getSession({ headers: c.req.raw.headers });
  if (!sess) return oauthError(c, 401, "access_denied", "Sign in first");

  const orgId = form.org_id ?? "";
  if (!orgId || !(await workspaceRole(c.env, orgId, sess.user.id))) {
    return oauthError(c, 403, "access_denied", "You do not have access to that workspace");
  }

  const code = `dmk_${randomToken()}`;
  const now = Date.now();
  await c.env.DB.batch([
    c.env.DB.prepare("delete from mcp_oauth_codes where expires_at < ?").bind(now - CODE_TTL_MS),
    c.env.DB.prepare(
      `insert into mcp_oauth_codes (code_hash, client_id, client_name, user_id, org_id, redirect_uri, code_challenge, resource, scope, expires_at, created_at)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(await sha256(code), client.clientId, client.clientName, sess.user.id, orgId, redirectUri, codeChallenge, expectedResource, scope, now + CODE_TTL_MS, now),
  ]);

  back.searchParams.set("code", code);
  if (state) back.searchParams.set("state", state);
  return c.redirect(back.href, 302);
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
  // Some OAuth clients pass client_id via HTTP Basic header with an empty secret even for public clients.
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
      // Reuse of a rotated refresh token revokes the entire grant.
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
