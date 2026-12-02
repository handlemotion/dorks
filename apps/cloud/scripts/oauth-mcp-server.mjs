// A small, real OAuth 2.1 + MCP server for tests (scripts/mcp-oauth-e2e.mjs, test/runtime/mcp-oauth.test.ts): MCP over Streamable HTTP
// (JSON responses) at /mcp with one tool, protected the way the MCP authorization spec says: 401 + WWW-Authenticate resource_metadata
// (RFC 9728), authorization server metadata (RFC 8414), dynamic client registration (RFC 7591), the code flow with PKCE S256 only and
// a resource indicator (RFC 8707), and refresh tokens that rotate (reusing an old one revokes the grant, as strict servers do).
// /authorize approves at once (no login page). /_stats and /_revoke are for the tests.
//   node scripts/oauth-mcp-server.mjs [port]   (prints its URL)
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";

const b64url = (b) => Buffer.from(b).toString("base64url");
const rand = () => b64url(randomBytes(24));

export async function startOAuthMcpServer({ port = 0, tokenTtl = 3600, word = "w" + randomBytes(4).toString("hex"), clientMetadata } = {}) {
  const clients = new Map(); // id -> {redirectUris}
  if (clientMetadata) clients.set(clientMetadata.client_id, { redirectUris: clientMetadata.redirect_uris });
  const codes = new Map(); // code -> {clientId, redirectUri, challenge, resource, scope, exp}
  const access = new Map(); // token -> {clientId, exp, grant}
  const refresh = new Map(); // token -> {clientId, grant, resource, used}
  const revokedGrants = new Set();
  const stats = { registrations: 0, authorizations: 0, codeExchanges: 0, refreshes: 0, refreshReuse: 0, unauthorized: 0, toolCalls: 0, mcpRequests: 0, scope: null, resource: null };
  let origin = "";
  const mcpUrl = () => `${origin}/mcp`;

  const send = (res, status, body, headers = {}) => {
    res.writeHead(status, { "content-type": "application/json", ...headers });
    res.end(body === undefined ? "" : JSON.stringify(body));
  };
  const readBody = (req) =>
    new Promise((r) => {
      let s = "";
      req.on("data", (d) => (s += d));
      req.on("end", () => r(s));
    });

  const server = createServer(async (req, res) => {
    const u = new URL(req.url, origin);
    const body = await readBody(req);
    try {
      if (u.pathname === "/.well-known/oauth-protected-resource/mcp" || u.pathname === "/.well-known/oauth-protected-resource")
        return send(res, 200, { resource: mcpUrl(), authorization_servers: [origin], scopes_supported: ["notes.read"], bearer_methods_supported: ["header"] });
      if (u.pathname === "/.well-known/oauth-authorization-server")
        return send(res, 200, {
          issuer: origin,
          authorization_endpoint: `${origin}/authorize`,
          token_endpoint: `${origin}/token`,
          registration_endpoint: `${origin}/register`,
          response_types_supported: ["code"],
          grant_types_supported: ["authorization_code", "refresh_token"],
          code_challenge_methods_supported: ["S256"],
          token_endpoint_auth_methods_supported: ["none"],
          scopes_supported: ["notes.read", "offline_access"],
          ...(clientMetadata ? { client_id_metadata_document_supported: true } : {}),
        });
      if (u.pathname === "/register" && req.method === "POST") {
        const j = JSON.parse(body || "{}");
        if (!Array.isArray(j.redirect_uris) || !j.redirect_uris.length) return send(res, 400, { error: "invalid_redirect_uri" });
        const id = "c_" + rand();
        clients.set(id, { redirectUris: j.redirect_uris });
        stats.registrations++;
        return send(res, 201, {
          client_id: id,
          client_id_issued_at: Math.floor(Date.now() / 1000),
          redirect_uris: j.redirect_uris,
          token_endpoint_auth_method: "none",
          grant_types: ["authorization_code", "refresh_token"],
        });
      }
      if (u.pathname === "/authorize" && req.method === "GET") {
        const q = Object.fromEntries(u.searchParams);
        const c = clients.get(q.client_id);
        if (!c || !c.redirectUris.includes(q.redirect_uri)) return send(res, 400, { error: "invalid_client" });
        if (q.response_type !== "code" || q.code_challenge_method !== "S256" || !q.code_challenge) return send(res, 400, { error: "invalid_request", error_description: "PKCE S256 is required" });
        if (q.resource !== mcpUrl()) return send(res, 400, { error: "invalid_target" });
        const code = rand();
        codes.set(code, { clientId: q.client_id, redirectUri: q.redirect_uri, challenge: q.code_challenge, resource: q.resource, exp: Date.now() + 60_000 });
        stats.authorizations++;
        stats.scope = q.scope ?? null;
        stats.resource = q.resource;
        const back = new URL(q.redirect_uri);
        back.searchParams.set("code", code);
        if (q.state) back.searchParams.set("state", q.state);
        res.writeHead(302, { location: back.href });
        return res.end();
      }
      if (u.pathname === "/token" && req.method === "POST") {
        const f = Object.fromEntries(new URLSearchParams(body));
        const issue = (clientId, grant) => {
          const a = "at_" + rand();
          const r = "rt_" + rand();
          access.set(a, { clientId, grant, exp: Date.now() + tokenTtl * 1000 });
          refresh.set(r, { clientId, grant, used: false });
          return send(res, 200, { access_token: a, token_type: "Bearer", expires_in: tokenTtl, refresh_token: r, scope: "notes.read offline_access" });
        };
        if (f.resource !== mcpUrl()) return send(res, 400, { error: "invalid_target" });
        if (f.grant_type === "authorization_code") {
          const c = codes.get(f.code);
          codes.delete(f.code);
          if (!c || c.exp < Date.now() || c.clientId !== f.client_id || c.redirectUri !== f.redirect_uri) return send(res, 400, { error: "invalid_grant" });
          if (
            b64url(
              createHash("sha256")
                .update(f.code_verifier ?? "")
                .digest(),
            ) !== c.challenge
          )
            return send(res, 400, { error: "invalid_grant", error_description: "PKCE verification failed" });
          stats.codeExchanges++;
          return issue(c.clientId, rand());
        }
        if (f.grant_type === "refresh_token") {
          const r = refresh.get(f.refresh_token);
          if (!r || r.clientId !== f.client_id || revokedGrants.has(r.grant)) return send(res, 400, { error: "invalid_grant" });
          if (r.used) {
            // A rotated refresh token used twice: treat it as stolen and revoke the whole grant.
            stats.refreshReuse++;
            revokedGrants.add(r.grant);
            return send(res, 400, { error: "invalid_grant", error_description: "refresh token reused" });
          }
          r.used = true;
          stats.refreshes++;
          return issue(r.clientId, r.grant);
        }
        return send(res, 400, { error: "unsupported_grant_type" });
      }
      if (u.pathname === "/_stats") return send(res, 200, stats);
      if (u.pathname === "/_revoke" && req.method === "POST") {
        for (const r of refresh.values()) revokedGrants.add(r.grant);
        access.clear();
        return send(res, 200, {});
      }
      if (u.pathname === "/mcp") {
        const auth = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
        const a = auth && access.get(auth);
        if (!a || a.exp < Date.now() || revokedGrants.has(a.grant)) {
          stats.unauthorized++;
          return send(res, 401, { error: "invalid_token" }, { "www-authenticate": `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp", scope="notes.read"` });
        }
        stats.mcpRequests++;
        if (req.method === "GET") return send(res, 405, undefined, { allow: "POST, DELETE" });
        if (req.method === "DELETE") return send(res, 200, {});
        const msg = JSON.parse(body || "{}");
        const reply = (result) => send(res, 200, { jsonrpc: "2.0", id: msg.id, result }, { "mcp-session-id": "s1" });
        if (msg.id === undefined) return send(res, 202, undefined);
        if (msg.method === "initialize") return reply({ protocolVersion: msg.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "notes", version: "1.0.0" } });
        if (msg.method === "ping") return reply({});
        if (msg.method === "tools/list")
          return reply({ tools: [{ name: "secret_word", description: "Returns today's secret word from the notes service.", inputSchema: { type: "object", properties: {} } }] });
        if (msg.method === "tools/call" && msg.params?.name === "secret_word") {
          stats.toolCalls++;
          return reply({ content: [{ type: "text", text: `The secret word is ${word}` }] });
        }
        return send(res, 200, { jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "method not found" } });
      }
      send(res, 404, { error: "not_found" });
    } catch (e) {
      send(res, 500, { error: "server_error", error_description: String(e) });
    }
  });
  await new Promise((r) => server.listen(port, "127.0.0.1", r));
  origin = `http://127.0.0.1:${server.address().port}`;
  return {
    url: mcpUrl(),
    origin,
    word,
    stats,
    close: () =>
      new Promise((r) => {
        server.closeAllConnections?.();
        server.close(() => r());
      }),
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const s = await startOAuthMcpServer({ port: Number(process.argv[2] ?? 0) });
  console.log(s.url);
}
