import { timingSafeEqual } from "node:crypto";
import type { Context, Hono } from "hono";
import { createMcpHandler, fromJsonSchema, isLegacyRequest, McpServer, WebStandardStreamableHTTPServerTransport, type CallToolResult, type JsonSchemaType } from "@modelcontextprotocol/server";
import { memorySkillFiles, SkillsExtension, type SkillCatalog } from "@modelcontextprotocol/server/ext/skills";
import { crewToolsFor, FEEDBACK_SKILL, FEEDBACK_SKILL_DESCRIPTION, FEEDBACK_SKILL_NAME, FEEDBACK_TOOL, renderCrew } from "@dorks/shared";
import { AppFail, type App } from "../app";
import { crewCall } from "../services/crew";
import { sendFeedback } from "../services/feedback";

// The dorks server as an MCP server for the owner's other agents (docs/crew.md): Claude Code, Claude Desktop, Cursor, Devin or a
// script can start dorks, message them, wait for them and read their answers, and report problems with Dorks (`feedback_send`,
// docs/feedback.md). Streamable HTTP on one endpoint, `POST /mcp` on the loopback UI listener, built on the MCP TypeScript SDK v2.
// 2026-07-28 requests are served statelessly by `createMcpHandler`; clients that still open with `initialize` (2025-11-25 and older) get
// a fresh server per request with plain JSON answers and no session id. Both serve the same tools and the `send-feedback` skill (the
// Skills extension, `skill://send-feedback/SKILL.md`). Auth is the owner token, the same bearer as the UI API.

export const MCP_PATH = "/mcp";
const SERVER_INFO = { name: "dorks", title: "Dorks", version: "0.2.0" };
const INSTRUCTIONS =
  "Dorks runs coding agents (dorks), each in its own cloud sandbox on its own branch, that open and follow pull requests. " +
  "Start one with dork_create (a self-contained task and a repo from repo_list), then dork_wait for it to settle and dork_get for its final answer; " +
  "steer it with dork_send. For a long goal, start a coordinator (dork_create with coordinator: true): it breaks the goal down and runs worker dorks itself. " +
  "When Dorks itself misbehaves, or the user asks you to tell the Dorks team something, report it with feedback_send (see the send-feedback skill).";

const tokenOk = (presented: string | undefined, owner: string) => {
  if (!presented) return false;
  const a = Buffer.from(presented);
  const b = Buffer.from(owner);
  return a.length === b.length && timingSafeEqual(a, b);
};

const text = (t: string, isError = false): CallToolResult => ({ content: [{ type: "text", text: t }], isError });

/** A refusal the agent should read (`AppFail`) is a tool error with its message; anything else is logged and stays generic. */
async function guarded(name: string, run: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await run();
  } catch (e) {
    if (e instanceof AppFail) return text(e.error.message, true);
    console.error("mcp tool failed", name, e instanceof Error ? e.message.slice(0, 200) : "unknown");
    return text("Something went wrong on the dorks server.", true);
  }
}

let skills: Promise<SkillCatalog> | undefined;
const skillCatalog = () =>
  (skills ??= SkillsExtension.load(
    memorySkillFiles({
      // JSON strings are valid YAML double-quoted scalars, so the frontmatter parses back to exactly these values.
      [`${FEEDBACK_SKILL_NAME}/SKILL.md`]: `---\nname: ${JSON.stringify(FEEDBACK_SKILL_NAME)}\ndescription: ${JSON.stringify(FEEDBACK_SKILL_DESCRIPTION)}\n---\n\n${FEEDBACK_SKILL}`,
    }),
    { strict: true },
  ));

/** One MCP server: the owner's crew tools and `feedback_send`, with the skills attached. Built per request (stateless). */
function serverFor(app: App, catalog: SkillCatalog) {
  const mcp = new McpServer(SERVER_INFO, { instructions: INSTRUCTIONS });
  for (const { audience: _a, inputSchema, name, ...t } of crewToolsFor("owner")) {
    mcp.registerTool(name, { ...t, inputSchema: fromJsonSchema<Record<string, unknown>>(inputSchema as JsonSchemaType) }, (args) =>
      guarded(name, async () => {
        const r = await crewCall(app, { owner: true }, name, args);
        return { content: [{ type: "text", text: renderCrew(r, app.now()) }], structuredContent: r as unknown as Record<string, unknown>, isError: false };
      }),
    );
  }
  const { name, inputSchema, ...feedback } = FEEDBACK_TOOL;
  mcp.registerTool(name, { ...feedback, inputSchema: fromJsonSchema<Record<string, unknown>>(inputSchema as JsonSchemaType) }, (args) =>
    guarded(name, async () => {
      const r = await sendFeedback(app, { owner: true }, args);
      return text(`Filed ${r.url}. Tell the user, with this link.`);
    }),
  );
  catalog.attach(mcp);
  return mcp;
}

const handlers = new WeakMap<App, ReturnType<typeof createMcpHandler>>();

async function serve(app: App, request: Request): Promise<Response> {
  const catalog = await skillCatalog();
  if (await isLegacyRequest(request)) {
    // 2025-era: a fresh server and transport per request, answering plain JSON (no SSE, no session id).
    const mcp = serverFor(app, catalog);
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await mcp.connect(transport);
    try {
      return await transport.handleRequest(request);
    } finally {
      void mcp.close();
    }
  }
  let modern = handlers.get(app);
  if (!modern) {
    modern = createMcpHandler(() => serverFor(app, catalog), { legacy: "reject", onerror: (e) => console.error("mcp request failed", e.message.slice(0, 200)) });
    handlers.set(app, modern);
  }
  return modern.fetch(request);
}

const reject = (c: Context, status: 401 | 403, message: string, headers: Record<string, string> = {}) => c.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message } }, status, headers);

/** Adds `POST /mcp` (and its 405s) to the UI listener's app. It sits outside `/api`, so it checks the owner token itself. */
export function mountMcp(api: Hono, app: App) {
  api.post(MCP_PATH, async (c) => {
    // DNS rebinding: a page in the owner's browser must not reach this. Non-browser clients send no Origin.
    const origin = c.req.header("origin");
    if (origin && !app.cfg.uiOrigins.includes(origin)) return reject(c, 403, "origin not allowed");
    const auth = c.req.header("authorization");
    if (!tokenOk(auth?.startsWith("Bearer ") ? auth.slice(7) : undefined, app.cfg.ownerToken)) return reject(c, 401, "unauthorized", { "WWW-Authenticate": "Bearer" });
    return serve(app, c.req.raw);
  });
  const notAllowed = (c: Context) => c.body(null, 405, { Allow: "POST" });
  api.get(MCP_PATH, notAllowed);
  api.delete(MCP_PATH, notAllowed);
}
