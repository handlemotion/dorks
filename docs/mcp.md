# MCP servers (Customize)

The owner adds MCP servers in **Customize**; every worker's agent gets their tools next to the built-in `dorks` server
(`infra/bridge/src/mcp.ts`). A server's tools show up as `mcp__<name>__<tool>`. The org's servers live on the Worker (dorks-cloud
`src/runtime/mcp.ts`, routes `/v1/orgs/:org/api/mcp-servers*` in `src/runtime/customize.ts`): members see them, owners and admins
change them.

- **Connectors** (`apps/web/src/components/connectors.ts`): the directory features servers for deployment, design, engineering,
  planning and documentation; search finds the rest of the catalog. Cloudflare and GitHub use a provider token. Vercel, Railway and
  Paper use browser OAuth.
- **Figma Desktop** (`localOnly`): Figma's Dev Mode server at `http://127.0.0.1:3845/mcp`, which only an agent on the owner's computer
  can reach. The Worker refuses it for an org ("Add it to a local workspace").
- **Custom remote (HTTP):** a URL plus optional headers, for any hosted server (Streamable HTTP). One that asks for an OAuth sign-in
  gets a **Sign in** button (see "OAuth" below).
- **Local command (stdio):** a command, arguments and environment variables. The command runs where the agent runs, so it must exist
  there (`npx` does on the base image; anything else belongs in a build's setup, see [builds](builds.md)).

## Where the values go

1. `PUT …/api/mcp-servers/:name` stores the server in `org_mcp_servers`. Header and env values (and the URL, which may hold a key)
   are sealed in one envelope per server under the org's key; views carry names only and the URL with userinfo and query redacted.
   On a replace, a `null` value keeps the saved one, so editing a URL does not ask for the token again.
2. `configure` carries `mcpServers` with the values in clear (`mcpServerConfigs`), only to the authenticated bridge. A server still
   `signed_out` is left out.
3. The bridge (`userMcpServers` in `infra/bridge/src/hooks.ts`) writes them into `claude-mcp.json` as `${DORKS_MCP_<i>_…}`
   references, URL included, and puts the values in the agent's environment. Claude Code expands the references when it loads
   `--mcp-config`, so no value is written to disk.
4. A change sends `fetch_configure` to every awake worker of the org (`reconfigureAwake`); each restarts its agent once the current
   turn ends. Sleeping ones get it on their next wake.

## OAuth

A remote server that answers unauthenticated discovery with 401 and publishes authorization metadata is an OAuth server. Saving it
without an `Authorization` header of its own marks it `signed_out`. The sign-in runs on the Worker, in the owner's browser, never in a
box (dorks-cloud `src/runtime/mcpOAuthFlow.ts` for the protocol, `src/runtime/mcpOAuth.ts` for its state in D1):

1. Discovery: `server/discover` (2026-07-28), else `initialize`; the 401's `resource_metadata` (RFC 9728, else the well-known
   paths), then the authorization server's RFC 8414 or OpenID metadata. A server without protected resource metadata is its own
   authorization server.
2. The client is Dorks' public Client ID Metadata Document (`/oauth/mcp/client-metadata.json`) where the provider supports it, else a
   dynamic registration (RFC 7591).
3. `POST …/api/mcp-servers/:name/oauth` returns the authorization URL (PKCE S256, a `resource` indicator). The callback
   (`GET /oauth/mcp/callback` on the Worker; the single-use random `state` is the capability) swaps the code for tokens, seals them
   with the server's other values, marks it `signed_in` and reconfigures awake workers. Pending sign-ins last ten minutes.
4. Agents never hold the refresh token. `configure` marks the server `oauth: true` without a token; the bridge points the agent at
   its loopback proxy (`infra/bridge/src/mcp-proxy.ts`), which adds a current `Authorization` from the bridge op
   `mcp_token {name, stale?}`. The Worker refreshes a token within a minute of expiry, or when the bridge reports it refused
   (`stale`), one refresh at a time per server.
5. A refresh the authorization server rejects signs the server out; Customize offers the sign-in again.
   `DELETE …/api/mcp-servers/:name/oauth` signs out by hand.

Names are lowercase (`^[a-z][a-z0-9_-]{0,31}$`); `dorks` and `computer` (Boat's computer-use server) are reserved. Codex workers get
the same servers as per-thread config overrides on `thread/start` (`mcp_servers.<name>`, over Codex's stdin, never argv or a file); a
header that is one `${DORKS_MCP_…}` reference stays a reference through `env_http_headers` (`infra/bridge/src/codex.ts`, `codexMcpConfig`).

## External MCP server

`dorks-cloud` also exposes a hosted remote MCP server at `https://api.dorks.build/mcp` (`apps/cloud/src/mcp/`) so external agents (such as Eevee, Claude, or Cursor) can run Dorks workers directly.

- **Worker-first surface (`src/mcp/tools.ts`):** external clients act as the coordinator themselves, so the server exposes 9 worker-first tools (`worker_create`, `worker_list`, `worker_get`, `worker_read`, `worker_send`, `worker_stop`, `worker_archive`, `repo_list`, `pr_status`). Coordinators (`mode: "nerd"`) are never created or listed through `/mcp`. `worker_create` resolves unambiguous short repository names, picks the build cloning the repo, and uses the member's model roster automatically.
- **OAuth 2.1 (`src/mcp/oauth.ts`, migration `0085_external_mcp_oauth.sql`):** unauthenticated requests return `401` with RFC 9728 `resource_metadata` pointing at `/.well-known/oauth-protected-resource/mcp`. Supports RFC 8414 metadata (`/.well-known/oauth-authorization-server`), RFC 7591 dynamic client registration (`/oauth/mcp/register`), Client ID Metadata Documents, PKCE S256, workspace consent in `apps/site` at `https://dorks.build/oauth/consent` (backed by `GET/POST /v1/oauth/mcp/consent`), rotating refresh tokens with reuse revocation at `/oauth/mcp/token`, and RFC 7009 revocation at `/oauth/mcp/revoke`.
