import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { McpServer } from "../src/mcp";
import { readAnswer, type Lease } from "../src/simulator";
import { closeBridges, fakeBridge } from "./helpers";

afterEach(closeBridges);

const listed = async (s: McpServer) => ((await s.handle(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }))) as any).result.tools.map((t: { name: string }) => t.name) as string[];
const call = (s: McpServer, name: string, args: unknown) => s.handle(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })) as Promise<any>;

/** A stand-in for a Limrun instance's MCP server (streamable HTTP, a session id, answers as server-sent events). */
async function fakeLimrunMcp() {
  const seen: { method: string; auth?: string; session?: string; params?: any }[] = [];
  const body = (req: IncomingMessage) =>
    new Promise<string>((r) => {
      let s = "";
      req.on("data", (c) => (s += c));
      req.on("end", () => r(s));
    });
  const srv = createServer(async (req, res) => {
    const msg = JSON.parse(await body(req));
    seen.push({ method: msg.method, auth: req.headers.authorization, session: req.headers["mcp-session-id"] as string | undefined, params: msg.params });
    if (msg.method === "notifications/initialized") return res.writeHead(202).end();
    const result =
      msg.method === "initialize"
        ? { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "limrun" } }
        : msg.params?.name === "ios-screenshot-and-element-tree"
          ? {
              content: [
                { type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" },
                { type: "text", text: "Button 'Sign in' at (120, 640)" },
              ],
            }
          : { content: [{ type: "text", text: "ok" }] };
    res.writeHead(200, { "content-type": "text/event-stream", ...(msg.method === "initialize" ? { "mcp-session-id": "sess-1" } : {}) });
    res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result })}\n\n`);
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/mcp`;
  return { url, seen, close: () => srv.close() };
}

describe("simulator tools", () => {
  it("are listed on a Linux worker only: not on a Mac (Xcode's own simulators) nor locally", async () => {
    for (const [runtime, has] of [
      ["linux", true],
      ["mac", false],
      ["local", false],
    ] as const) {
      const b = await fakeBridge({ "crew.role": () => ({ role: null, provider: "claude", runtime }) });
      const names = await listed(new McpServer(b.env));
      expect(names.includes("simulator_lease"), runtime).toBe(has);
      expect(names.includes("simulator_use"), runtime).toBe(has);
    }
  });

  it("leases through the bridge, drives the instance's MCP with its own token and releases it", async () => {
    const lim = await fakeLimrunMcp();
    const lease: Lease = {
      instanceId: "ios_1",
      model: "iphone",
      apiUrl: "https://d.test",
      token: "inst-token",
      mcpUrl: lim.url,
      streamUrl: "https://console.limrun.com/s#x",
      expiresAt: Date.now() + 3_600_000,
    };
    const sent: any[] = [];
    const b = await fakeBridge({
      "crew.role": () => ({ role: null, provider: "claude", runtime: "linux" }),
      simulator: (p: any) => (sent.push(p), p.action === "release" ? { released: true } : { lease, reused: false }),
    });
    const s = new McpServer(b.env);
    const leased = await call(s, "simulator_lease", {});
    expect(leased.result.content[0].text).toContain("Leased an iPhone simulator (ios_1)");
    expect(leased.result.content[0].text).toContain("https://console.limrun.com/s#x");
    const shot = await call(s, "simulator_screenshot", {});
    expect(shot.result.isError).toBe(false);
    expect(shot.result.content[0]).toEqual({ type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" });
    expect(shot.result.content[1].text).toContain("Sign in");
    await call(s, "simulator_use", { actions: [{ type: "tap", x: 120, y: 640 }] });
    expect(lim.seen.map((m) => m.method)).toEqual(["initialize", "notifications/initialized", "tools/call", "tools/call"]);
    expect(lim.seen.every((m) => m.auth === "Bearer inst-token")).toBe(true);
    expect(lim.seen.slice(1).every((m) => m.session === "sess-1")).toBe(true);
    expect(lim.seen[3]!.params).toEqual({ name: "ios-use", arguments: { actions: [{ type: "tap", x: 120, y: 640 }] } });
    expect((await call(s, "simulator_release", {})).result.content[0].text).toBe("Released the simulator.");
    expect(sent.map((p) => p.action)).toEqual(["lease", "release"]);
    lim.close();
  });

  it("says to lease first when none is held", async () => {
    const b = await fakeBridge({ "crew.role": () => ({ role: null, provider: "claude", runtime: "linux" }), simulator: () => ({ lease: null }) });
    const r = await call(new McpServer(b.env), "simulator_screenshot", {});
    expect(r.result.isError).toBe(true);
    expect(r.result.content[0].text).toContain("simulator_lease");
  });

  it("reads a JSON-RPC answer from a plain JSON body too", async () => {
    const res = new Response(JSON.stringify({ jsonrpc: "2.0", id: 4, result: { ok: 1 } }), { headers: { "content-type": "application/json" } });
    expect(await readAnswer(res, 4)).toMatchObject({ result: { ok: 1 } });
  });
});
