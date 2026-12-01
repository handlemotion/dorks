# MCP servers (Customize)

This page is about MCP servers the owner gives to agents. The other direction, the dorks server as an MCP server for the owner's
other agents (and the crew tools of coordinator dorks), is in [crews](crew.md).

The owner adds MCP servers in **Customize**; agents get their tools when configured, in local sessions and sandboxes, next to the built-in `dorks` server
(`infra/bridge/src/mcp.ts`). A server's tools show up as `mcp__<name>__<tool>`.

- **Connectors** (`apps/web/src/components/connectors.ts`): the directory features servers for deployment, design, engineering,
  planning and documentation. Search also finds the rest of the catalog, including ClickUp and Airtable. Cloudflare and GitHub
  use a provider token. Vercel, Railway, and Paper use browser OAuth, with connections shared by the workspace's agents.
- **Figma Desktop**: enable the server in Figma's Dev Mode, then install the preset in a local Dorks workspace. It uses
  `http://127.0.0.1:3845/mcp` and is sent only to sessions running on this computer.
- **Custom remote (HTTP):** a URL plus optional headers, for any other hosted server (Streamable HTTP). One that asks for an OAuth
  sign-in gets a **Sign in** button (see "OAuth" below); saving it opens the sign-in straight away. The Plugins directory, sidebar, and
  detail view use the server’s HTTPS origin favicon when available.
- **Local command (stdio):** a command, arguments and environment variables. The command runs where the agent runs, so it must exist
  there (`npx` does on the base image; anything else belongs in a build's setup, see `builds.md`).

## Where the values go

1. `PUT /api/mcp-servers/:name` stores the server in `mcp_servers` (`apps/server/src/services/mcpServers.ts`). Header and env values
   are sealed in one AES-GCM envelope per server; `GET /api/mcp-servers` returns their names only. On a replace, a `null` value keeps
   the saved one, so editing a URL does not ask for the token again.
2. The `configure` frame carries `mcpServers` with the values in clear, like the other secrets: only over the authenticated bridge
   socket, never in a command row.
3. The bridge (`userMcpServers` in `infra/bridge/src/hooks.ts`) writes them into `claude-mcp.json` as `${DORKS_MCP_<i>_…}` references,
   URL included (hosted servers often carry a key in it), and puts the values in the agent's environment. Claude Code expands the
   references when it loads `--mcp-config`, so no value is written to disk.
4. A change restarts every awake agent on its session once its current turn ends (a fresh `configure`, as for a model change);
   sleeping ones get it on their next wake.

## OAuth

A remote server that answers unauthenticated discovery with 401 and publishes authorization metadata is an OAuth server
(`apps/server/src/services/mcpOAuth.ts`). Saving it (without an `Authorization` header of its own) marks it `signed_out`; agents
do not get it until the owner signs in. The sign-in runs on the dorks server, in the owner's browser, never in a sandbox:

1. Discovery: Dorks tries `server/discover` (2026-07-28) and falls back to `initialize` for older servers. It reads the 401's `resource_metadata` (RFC 9728, else the well-known paths), then the authorization server's RFC 8414 or
   OpenID metadata. A server without protected resource metadata is its own authorization server (the 2025-03-26 spec).
2. Dorks uses its public Client ID Metadata Document for supported providers and known callbacks. Older providers can register
   a client dynamically (RFC 7591). The client is reused while the issuer and redirect stay the same.
3. `POST /api/mcp-servers/:name/oauth {base}` returns the authorization URL (PKCE S256, a `resource` indicator, the challenge's
   scope plus `offline_access` when offered). `base` is the URL the browser reaches this server at. The callback
   (`GET /oauth/mcp/callback`, no token: the single-use random `state` is the capability) swaps the code for tokens, seals them with
   the server's other values, marks it `signed_in` and restarts awake agents once their turn ends.
4. Agents never hold the refresh token. The configure frame marks the server `oauth: true` without a token; the bridge points the
   agent's config at its loopback proxy (`infra/bridge/src/mcp-proxy.ts`, a random secret path passed by `${…}` reference), which
   adds a current `Authorization` from the bridge RPC `mcp_token {name, stale?}`. The server refreshes the token when it is within a
   minute of expiry, or when the bridge reports it refused (`stale`). A 401 gets one retry with a refreshed token.
5. A refresh the authorization server rejects (`invalid_grant`) signs the server out; Customize offers the sign-in again.
   `DELETE /api/mcp-servers/:name/oauth` signs out by hand. Pending sign-ins live in memory for ten minutes.

Names are lowercase (`^[a-z][a-z0-9_-]{0,31}$`); `dorks` and `computer` (Boat's computer-use server) are reserved. Codex sessions get
the same servers as per-thread config overrides on `thread/start` (`mcp_servers.<name>`, over Codex's stdin, never argv or a file); a
header that is one `${DORKS_MCP_…}` reference stays a reference through `env_http_headers` (`infra/bridge/src/codex.ts`, `codexMcpConfig`).
