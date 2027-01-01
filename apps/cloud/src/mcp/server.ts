// External remote MCP server on dorks-cloud (/mcp): Streamable HTTP JSON-RPC 2.0 + OAuth 2.1.
// Stateless per request; works with Eevee, Claude, Cursor, ChatGPT, and MCP 2025-06-18 / 2025-11-25 / 2026-07-28 clients.
import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import type { RuntimeEnv } from "../runtime/env";
import type { AppEnv } from "../session";
import { authenticateMcpToken, MCP_PATH, mcpOAuthRoutes, wwwAuthenticateHeader, type McpPrincipal } from "./oauth";
import { callExternalMcpTool, EXTERNAL_MCP_TOOLS } from "./tools";

const SUPPORTED_VERSIONS = ["2026-07-28", "2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"] as const;
const DEFAULT_PROTOCOL_VERSION = "2025-06-18";

const SERVER_INFO = {
  name: "dorks",
  title: "Dorks",
  version: "1.0.0",
};

const SERVER_INSTRUCTIONS =
  "Dorks runs autonomous coding and research workers in cloud sandboxes (or the user's connected Mac). " +
  "You are the coordinator: use `worker_create` to start independent tasks in a repository (they run asynchronously in the background and open PRs), " +
  "`worker_send` to steer an existing worker, `worker_get` / `worker_list` / `worker_read` to check progress and read final answers, " +
  "and `pr_status` to verify live GitHub PR state before reporting it.";

interface JsonRpcRequest {
  jsonrpc?: unknown;
  id?: string | number | null;
  method?: unknown;
  params?: Record<string, unknown>;
}

const rpcOk = (id: string | number | null, result: Record<string, unknown>) => ({ jsonrpc: "2.0", id, result });
const rpcErr = (id: string | number | null, code: number, message: string, data?: unknown) => ({
  jsonrpc: "2.0",
  id,
  error: { code, message, ...(data !== undefined ? { data } : {}) },
});

function negotiateVersion(requested: unknown): string {
  if (typeof requested === "string" && (SUPPORTED_VERSIONS as readonly string[]).includes(requested)) return requested;
  return DEFAULT_PROTOCOL_VERSION;
}

async function handleRpcMessage(env: RuntimeEnv, principal: McpPrincipal, raw: unknown): Promise<Record<string, unknown> | null> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return rpcErr(null, -32600, "Invalid Request");
  }
  const msg = raw as JsonRpcRequest;
  const method = typeof msg.method === "string" ? msg.method : "";
  const isNotification = msg.id === undefined;
  const id = msg.id ?? null;

  if (!method) return isNotification ? null : rpcErr(id, -32600, "Invalid Request: missing method");

  if (isNotification) {
    // notifications/initialized, notifications/cancelled, etc. -> 202 Accepted with no response body.
    return null;
  }

  if (method === "initialize") {
    const protocolVersion = negotiateVersion(msg.params?.protocolVersion);
    return rpcOk(id, {
      protocolVersion,
      capabilities: { tools: {} },
      serverInfo: SERVER_INFO,
      instructions: SERVER_INSTRUCTIONS,
    });
  }

  if (method === "server/discover") {
    return rpcOk(id, {
      protocolVersion: "2026-07-28",
      capabilities: { tools: {} },
      serverInfo: SERVER_INFO,
      instructions: SERVER_INSTRUCTIONS,
    });
  }

  if (method === "ping") return rpcOk(id, {});

  if (method === "tools/list") {
    return rpcOk(id, { tools: EXTERNAL_MCP_TOOLS });
  }

  if (method === "tools/call") {
    const name = typeof msg.params?.name === "string" ? msg.params.name : "";
    if (!name) return rpcErr(id, -32602, "Invalid params: tool name is required");
    const rawArgs = msg.params?.arguments;
    const args = rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs) ? (rawArgs as Record<string, unknown>) : {};
    const outcome = await callExternalMcpTool(env, principal, name, args);
    return rpcOk(id, {
      content: [{ type: "text", text: outcome.text }],
      structuredContent: outcome.structuredContent,
      ...(outcome.isError ? { isError: true } : {}),
    });
  }

  return rpcErr(id, -32601, `Method not found: ${method}`);
}

function unauthorized(c: Context<AppEnv>, description?: string) {
  c.header("WWW-Authenticate", wwwAuthenticateHeader(c.env, c.req.url, description ? "invalid_token" : undefined, description));
  c.header("Cache-Control", "no-store");
  return c.json({ error: "unauthorized", error_description: description ?? "Authentication required" }, 401);
}

export const externalMcpRoutes = new Hono<AppEnv>();

// OAuth 2.1 discovery, registration, consent, token, and revocation endpoints.
externalMcpRoutes.route("/", mcpOAuthRoutes);

// Permissive CORS for remote MCP clients on /mcp.
externalMcpRoutes.use(
  MCP_PATH,
  cors({
    origin: "*",
    allowMethods: ["GET", "POST", "DELETE", "OPTIONS"],
    allowHeaders: ["Content-Type", "Authorization", "Accept", "MCP-Protocol-Version", "Mcp-Session-Id"],
    exposeHeaders: ["WWW-Authenticate", "MCP-Protocol-Version"],
  }),
);

/** Streamable HTTP GET: stateless server has no unsolicited SSE stream, so 405 after auth check (401 when unauthenticated). */
externalMcpRoutes.get(MCP_PATH, async (c) => {
  const principal = await authenticateMcpToken(c.env, c.req.raw);
  if (!principal) return unauthorized(c);
  c.header("Allow", "POST, DELETE");
  return c.body(null, 405);
});

/** Streamable HTTP DELETE: stateless session teardown succeeds cleanly. */
externalMcpRoutes.delete(MCP_PATH, async (c) => {
  const principal = await authenticateMcpToken(c.env, c.req.raw);
  if (!principal) return unauthorized(c);
  return c.json({});
});

/** Streamable HTTP POST: JSON-RPC 2.0 request (single or batch). */
externalMcpRoutes.post(MCP_PATH, async (c) => {
  const principal = await authenticateMcpToken(c.env, c.req.raw);
  if (!principal) return unauthorized(c);

  let payload: unknown;
  try {
    payload = await c.req.json();
  } catch {
    return c.json(rpcErr(null, -32700, "Parse error: invalid JSON"), 400);
  }

  const renv = c.env as RuntimeEnv;
  if (Array.isArray(payload)) {
    if (!payload.length) return c.json(rpcErr(null, -32600, "Invalid Request: empty batch"), 400);
    const replies = (await Promise.all(payload.slice(0, 20).map((m) => handleRpcMessage(renv, principal, m)))).filter(
      (r): r is Record<string, unknown> => r !== null,
    );
    if (!replies.length) return c.body(null, 202);
    return c.json(replies);
  }

  const reply = await handleRpcMessage(renv, principal, payload);
  if (!reply) return c.body(null, 202);
  return c.json(reply);
});
