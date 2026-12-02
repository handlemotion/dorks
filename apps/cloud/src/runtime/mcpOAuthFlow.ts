// The protocol half of MCP authorization (handlemotion/dorks apps/server/src/services/mcpOAuth.ts, docs/mcp.md "OAuth"), with no
// D1 and no Worker bindings so it runs under node --test too: discovery (RFC 9728 protected resource metadata, then RFC 8414 /
// OpenID discovery), client metadata or dynamic registration (RFC 7591), the code flow with PKCE (S256) and a resource
// indicator (RFC 8707), and the token endpoint. src/runtime/mcpOAuth.ts keeps the state in D1.

/** What the sealed envelope keeps for an OAuth server (as apps/server's OAuthSealed). */
export interface OAuthSealed {
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  resource: string;
  scope?: string;
  client: { id: string; secret?: string; auth: "none" | "client_secret_basic" | "client_secret_post"; redirectUri: string };
  tokens?: OAuthTokens;
}
export type OAuthTokens = { access: string; refresh?: string; expiresAt: number | null };

export interface Discovery {
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  registrationEndpoint?: string;
  supportsClientMetadata: boolean;
  resource: string;
  scope?: string;
}

export type Fetch = (input: string | URL, init?: RequestInit) => Promise<Response>;

const TIMEOUT_MS = 10_000;
/** How long a sign-in waits for its callback. */
export const PENDING_MS = 10 * 60_000;
/** A token this close to expiry is refreshed before it is handed out. */
export const MARGIN_MS = 60_000;
export const CALLBACK_PATH = "/oauth/mcp/callback";
export const CLIENT_METADATA_PATH = "/oauth/mcp/client-metadata.json";
export const clientMetadata = (origin: string, siteOrigin = origin) => ({
  client_id: origin + CLIENT_METADATA_PATH,
  client_name: "Dorks",
  client_uri: siteOrigin,
  redirect_uris: [origin + CALLBACK_PATH, "http://127.0.0.1:4747" + CALLBACK_PATH, "http://localhost:4747" + CALLBACK_PATH],
  grant_types: ["authorization_code", "refresh_token"],
  response_types: ["code"],
  token_endpoint_auth_method: "none",
});

/** apps/server's AppFail codes: not_found 404, invalid 400, failed 502 (the server's sign-in), not_configured (sign in again). */
export class OAuthError extends Error {
  readonly code: "not_found" | "invalid" | "failed" | "not_configured";
  constructor(code: OAuthError["code"], message: string) {
    super(message);
    this.code = code;
  }
}
export const oauthFail = (code: OAuthError["code"], message: string): never => {
  throw new OAuthError(code, message);
};
/** The token endpoint answered `invalid_grant` (or 401): the grant is gone and the server must be signed in to again. */
export class GrantGone extends Error {}

type Json = Record<string, unknown>;

const b64url = (b: Uint8Array) =>
  btoa(String.fromCharCode(...b))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
export const randomToken = () => b64url(crypto.getRandomValues(new Uint8Array(32)));
export const sha256b64url = async (s: string) => b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))));

async function get(f: Fetch, url: string): Promise<Json | null> {
  try {
    const res = await f(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) return null;
    const v = (await res.json()) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : null;
  } catch {
    return null;
  }
}

/** Discover an OAuth challenge on modern MCP servers and servers that still expect initialize. */
async function probe(f: Fetch, url: string, headers: Record<string, string>): Promise<Response | null> {
  const version = "2026-07-28";
  const method = "server/discover";
  const clientInfo = { name: "dorks", version: "1" };
  const sharedHeaders = { ...headers, "content-type": "application/json", accept: "application/json, text/event-stream" };
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  const post = async (method: string, params: object, headers: Record<string, string>) => {
    const res = await f(url, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal });
    await res.body?.cancel().catch(() => {});
    return res;
  };
  try {
    const modern = await post(
      method,
      { _meta: { "io.modelcontextprotocol/protocolVersion": version, "io.modelcontextprotocol/clientInfo": clientInfo, "io.modelcontextprotocol/clientCapabilities": {} } },
      { ...sharedHeaders, "mcp-protocol-version": version, "mcp-method": method },
    );
    // A challenge is independent of the protocol version. A modern response carries the version header.
    if (modern.status === 401 || modern.headers.get("mcp-protocol-version") === version || modern.status >= 500) return modern;
    return await post("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo }, sharedHeaders);
  } catch {
    return null;
  }
}

const param = (header: string, name: string) => new RegExp(`${name}="([^"]*)"`, "i").exec(header)?.[1];

const httpsOrLoopback = (raw: unknown): raw is string => {
  if (typeof raw !== "string") return false;
  try {
    const u = new URL(raw);
    return u.protocol === "https:" || (u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname));
  } catch {
    return false;
  }
};

/** `/.well-known/<kind>` inserted before the path, as RFC 8414 and RFC 9728 place it, then at the root. */
function wellKnown(base: string, kind: string): string[] {
  const u = new URL(base);
  const path = u.pathname.replace(/\/+$/, "");
  return [...(path ? [`${u.origin}/.well-known/${kind}${path}`] : []), `${u.origin}/.well-known/${kind}`];
}

async function firstJson(f: Fetch, urls: string[], ok: (j: Json) => boolean): Promise<Json | null> {
  for (const u of new Set(urls)) {
    const j = await get(f, u);
    if (j && ok(j)) return j;
  }
  return null;
}

/** The authorization server's metadata: RFC 8414 first, then OpenID discovery (inserted before the path, then appended to it). */
function findAuthServer(f: Fetch, issuer: string): Promise<Json | null> {
  const path = new URL(issuer).pathname.replace(/\/+$/, "");
  const urls = [...wellKnown(issuer, "oauth-authorization-server"), ...wellKnown(issuer, "openid-configuration"), ...(path ? [`${issuer.replace(/\/+$/, "")}/.well-known/openid-configuration`] : [])];
  return firstJson(f, urls, (j) => httpsOrLoopback(j.authorization_endpoint) && httpsOrLoopback(j.token_endpoint));
}

/** What to ask for: the challenge's scope, else what the resource lists, plus offline_access when the server offers it. */
function scopeOf(www: string, prm: Json | null, as: Json): string | undefined {
  const listed = Array.isArray(prm?.scopes_supported) ? (prm.scopes_supported as string[]).join(" ") : undefined;
  const scope = (param(www, "scope") ?? listed)?.trim();
  if (!scope) return undefined;
  // Without offline_access some servers issue no refresh token, and agents would lose the server within the hour.
  const offline = Array.isArray(as.scopes_supported) && as.scopes_supported.includes("offline_access") && !scope.split(" ").includes("offline_access");
  return offline ? `${scope} offline_access` : scope;
}

/** Where to sign in to the server at `url`, or null when it does not speak MCP authorization. */
export async function discover(f: Fetch, url: string, headers: Record<string, string>): Promise<Discovery | null> {
  const res = await probe(f, url, headers);
  if (res?.status !== 401) return null;
  const www = res.headers.get("www-authenticate") ?? "";
  const metadataUrl = param(www, "resource_metadata");
  const prmUrls = [...(httpsOrLoopback(metadataUrl) ? [metadataUrl] : []), ...wellKnown(url, "oauth-protected-resource")];
  const prm = await firstJson(f, prmUrls, (j) => Array.isArray(j.authorization_servers));
  // No protected resource metadata: the 2025-03-26 spec's server, which is its own authorization server.
  const issuer: string | undefined = prm ? (prm.authorization_servers as unknown[]).find(httpsOrLoopback) : new URL(url).origin;
  if (!issuer) return null;
  const as = await findAuthServer(f, issuer);
  if (!as) return null;
  return {
    issuer,
    authorizationEndpoint: as.authorization_endpoint as string,
    tokenEndpoint: as.token_endpoint as string,
    registrationEndpoint: httpsOrLoopback(as.registration_endpoint) ? as.registration_endpoint : undefined,
    supportsClientMetadata: as.client_id_metadata_document_supported === true,
    resource: typeof prm?.resource === "string" ? prm.resource : url.split("#")[0]!,
    scope: scopeOf(www, prm, as),
  };
}

/** Whether saving `url` should offer a sign-in: it answers 401 and publishes authorization metadata. */
export const asksForOAuth = async (f: Fetch, url: string, headers: Record<string, string>) => !!(await discover(f, url, headers));

const oauthErrorText = (b: Json) => (typeof b.error === "string" ? `${b.error}${typeof b.error_description === "string" ? `: ${b.error_description.slice(0, 200)}` : ""}` : undefined);

/** Registers Dorks with the authorization server as a public client (or whatever kind it hands back). */
export async function register(f: Fetch, endpoint: string, redirectUri: string): Promise<OAuthSealed["client"]> {
  let res: Response;
  try {
    res = await f(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ client_name: "Dorks", redirect_uris: [redirectUri], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    return oauthFail("failed", "The server's sign-in could not be reached");
  }
  const body = (await res.json().catch(() => ({}))) as Json;
  if (!res.ok || typeof body.client_id !== "string") oauthFail("failed", `The server refused to register Dorks (${oauthErrorText(body) ?? res.status})`);
  const method = body.token_endpoint_auth_method;
  const secret = typeof body.client_secret === "string" ? body.client_secret : undefined;
  const auth = method === "client_secret_post" || method === "client_secret_basic" ? method : secret ? "client_secret_basic" : "none";
  return { id: body.client_id as string, secret, auth, redirectUri };
}

/** Reuse the saved client, then prefer the public client ID for this Worker's HTTPS callback. */
export async function oauthClient(f: Fetch, d: Discovery, redirectUri: string, name: string, previous?: OAuthSealed): Promise<OAuthSealed["client"]> {
  if (previous?.issuer === d.issuer && previous.client.redirectUri === redirectUri) return previous.client;
  const callback = new URL(redirectUri);
  if (d.supportsClientMetadata && callback.protocol === "https:" && redirectUri === callback.origin + CALLBACK_PATH) {
    return { id: callback.origin + CLIENT_METADATA_PATH, auth: "none", redirectUri };
  }
  if (d.registrationEndpoint) return register(f, d.registrationEndpoint, redirectUri);
  if (d.supportsClientMetadata) return oauthFail("invalid", `${name}'s sign-in requires a public HTTPS callback.`);
  return oauthFail("invalid", `${name}'s sign-in does not let new apps register. Add a token as a header instead.`);
}

/** The authorization URL for a sign-in with PKCE (S256) and a resource indicator. */
export async function authorizeUrl(d: Pick<Discovery, "issuer" | "authorizationEndpoint" | "resource" | "scope">, client: OAuthSealed["client"], verifier: string, state: string): Promise<string> {
  const q = new URL(d.authorizationEndpoint);
  q.searchParams.set("response_type", "code");
  q.searchParams.set("client_id", client.id);
  q.searchParams.set("redirect_uri", client.redirectUri);
  q.searchParams.set("code_challenge", await sha256b64url(verifier));
  q.searchParams.set("code_challenge_method", "S256");
  q.searchParams.set("state", state);
  q.searchParams.set("resource", d.resource);
  if (d.issuer === "https://backboard.railway.com" && URL.canParse(d.resource) && new URL(d.resource).origin === "https://mcp.railway.com") {
    // Railway requires openid, and only issues refresh tokens when offline_access is requested with consent.
    const scopes = new Set(d.scope?.split(/\s+/));
    q.searchParams.set("scope", [...scopes.add("openid").add("offline_access")].join(" "));
    q.searchParams.set("prompt", "consent");
  } else if (d.scope) q.searchParams.set("scope", d.scope);
  return q.href;
}

export type TokenGrant = { grant_type: "authorization_code"; code: string; code_verifier: string } | { grant_type: "refresh_token"; refresh_token: string };

/** Calls the token endpoint. `invalid_grant` (GrantGone) means the grant is gone (revoked, expired): sign in again. */
export async function tokenRequest(f: Fetch, o: OAuthSealed, grant: TokenGrant, now = Date.now()): Promise<OAuthTokens> {
  const form = new URLSearchParams({ ...grant, resource: o.resource });
  if (grant.grant_type === "authorization_code") form.set("redirect_uri", o.client.redirectUri);
  const headers: Record<string, string> = { "content-type": "application/x-www-form-urlencoded", accept: "application/json" };
  if (o.client.auth === "client_secret_basic" && o.client.secret) {
    headers.authorization = `Basic ${btoa(`${encodeURIComponent(o.client.id)}:${encodeURIComponent(o.client.secret)}`)}`;
  } else {
    form.set("client_id", o.client.id);
    if (o.client.auth === "client_secret_post" && o.client.secret) form.set("client_secret", o.client.secret);
  }
  let res: Response;
  try {
    res = await f(o.tokenEndpoint, { method: "POST", headers, body: form.toString(), signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    return oauthFail("failed", "The server's sign-in could not be reached");
  }
  const body = (await res.json().catch(() => ({}))) as Json;
  if (!res.ok || typeof body.access_token !== "string") {
    if (body.error === "invalid_grant" || res.status === 401) throw new GrantGone(oauthErrorText(body) ?? `answered ${res.status}`);
    oauthFail("failed", `The server's sign-in answered ${oauthErrorText(body) ?? res.status}`);
  }
  const expiresIn = Number(body.expires_in);
  return {
    access: body.access_token as string,
    refresh: typeof body.refresh_token === "string" ? body.refresh_token : grant.grant_type === "refresh_token" ? grant.refresh_token : undefined,
    expiresAt: Number.isFinite(expiresIn) && expiresIn > 0 ? now + expiresIn * 1000 : null,
  };
}

/** Whether `t` can be handed out as it is: not the token the bridge just saw refused, and not within MARGIN_MS of expiry. */
export const isFresh = (t: OAuthTokens | undefined, stale: string | undefined, now: number): boolean => !!t && t.access !== stale && (t.expiresAt === null || t.expiresAt - MARGIN_MS > now);

/** The page the browser lands on after a sign-in. Static text, nothing from the query echoed unescaped. */
export function callbackPage(r: { ok: boolean; message: string }): string {
  const esc = r.message.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${r.ok ? "Signed in" : "Sign-in failed"}</title>
<style>body{font:14px/1.5 system-ui,sans-serif;background:#fafafa;color:#171717;display:grid;place-items:center;min-height:100vh;margin:0}main{max-width:28rem;padding:2rem}h1{font-size:15px;font-weight:500;margin:0 0 .5rem}p{margin:0;color:#525252}@media(prefers-color-scheme:dark){body{background:#171717;color:#fafafa}p{color:#a3a3a3}}</style>
<main><h1>${r.ok ? "Signed in" : "Sign-in failed"}</h1><p>${esc}</p></main>`;
}
