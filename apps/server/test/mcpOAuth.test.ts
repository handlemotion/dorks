import { describe, expect, it } from "vite-plus/test";
import { AppFail } from "../src/app";
import { finishMcpSignIn, startMcpSignIn } from "../src/services/mcpOAuth";
import { mcpToken } from "../src/services/bridge";
import { putMcpServer } from "../src/services/mcpServers";
import { fakeFetch, harness } from "./harness";

// MCP authorization (docs/mcp.md, "OAuth"): the token the owner signs in for is sent to the server they saved, so that server's
// metadata must not name another resource (RFC 9728 §3.3), or its sign-in would mint a token for someone else's service.

function setup(resource: (mcp: URL) => string) {
  const fetch = fakeFetch((url, init) => {
    if (url.hostname === "mcp.example.com" && url.pathname === "/mcp") {
      if (JSON.parse(init?.body as string).method !== "initialize") return new Response(null, { status: 400 });
      return new Response("{}", { status: 401, headers: { "www-authenticate": 'Bearer resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource/mcp"' } });
    }
    if (url.pathname.startsWith("/.well-known/oauth-protected-resource")) return Response.json({ resource: resource(url), authorization_servers: ["https://auth.service.test"] });
    if (url.hostname === "auth.service.test" && url.pathname === "/.well-known/oauth-authorization-server")
      return Response.json({
        issuer: "https://auth.service.test",
        authorization_endpoint: "https://auth.service.test/authorize",
        token_endpoint: "https://auth.service.test/token",
        registration_endpoint: "https://auth.service.test/register",
      });
    if (url.pathname === "/register") return Response.json({ client_id: "c1" });
    return new Response("{}", { status: 404 });
  });
  return harness({ fetch });
}

const code = (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e) => (e instanceof AppFail ? e.error.code : String(e)),
  );

describe("MCP sign-in", () => {
  it("refuses metadata that names another server's resource, and signs in for its own", async () => {
    const evil = setup(() => "https://mcp.other-service.test/mcp");
    expect(await code(putMcpServer(evil.app, "lookalike", { transport: "http", url: "https://mcp.example.com/mcp" }))).toBe("invalid");

    for (const own of ["https://mcp.example.com/mcp", "https://mcp.example.com/mcp/", "https://mcp.example.com"]) {
      const h = setup(() => own);
      await putMcpServer(h.app, "example", { transport: "http", url: "https://mcp.example.com/mcp" });
      const { url } = await startMcpSignIn(h.app, "example", "http://127.0.0.1:4747");
      expect(new URL(url).searchParams.get("resource"), own).toBe(own);
    }
  });
});

describe("MCP tokens for agents", () => {
  it("are minted only for a running dork, and a dork cannot force refreshes in a loop", async () => {
    let minted = 0;
    const fetch = fakeFetch((url) => {
      if (url.hostname === "mcp.example.com" && url.pathname === "/mcp") return new Response("{}", { status: 401 });
      if (url.pathname === "/.well-known/oauth-authorization-server")
        return Response.json({
          issuer: "https://mcp.example.com",
          authorization_endpoint: "https://mcp.example.com/authorize",
          token_endpoint: "https://mcp.example.com/token",
          registration_endpoint: "https://mcp.example.com/register",
        });
      if (url.pathname === "/register") return Response.json({ client_id: "c1" });
      if (url.pathname === "/token") return Response.json({ access_token: `a${++minted}`, refresh_token: `r${minted}`, expires_in: 3600 });
      return new Response("{}", { status: 404 });
    });
    const h = harness({ fetch });
    await putMcpServer(h.app, "example", { transport: "http", url: "https://mcp.example.com/mcp" });
    const state = new URL((await startMcpSignIn(h.app, "example", "http://127.0.0.1:4747")).url).searchParams.get("state")!;
    expect((await finishMcpSignIn(h.app, { state, code: "c" })).ok).toBe(true);
    const id = h.seed("working");
    const token = (dork: string, stale?: string) => mcpToken(h.app, dork, "example", stale);

    expect(await token(id)).toMatchObject({ authorization: "Bearer a1" });
    // The server refused a1: one refresh. Asking again at once with the new token is a loop, not a refusal, so it gets what there is.
    expect(await token(id, "a1")).toMatchObject({ authorization: "Bearer a2" });
    expect(await token(id, "a2")).toMatchObject({ authorization: "Bearer a2" });
    expect(minted).toBe(2);
    await h.advance(61_000);
    expect(await token(id, "a2")).toMatchObject({ authorization: "Bearer a3" });

    const archived = h.seed("idle");
    h.app.db.run("UPDATE dorks SET archived = 1 WHERE id = ?", archived);
    expect(await code(token(archived))).toBe("forbidden");
    expect(await code(token(h.seed("sleeping")))).toBe("forbidden");
  });
});
