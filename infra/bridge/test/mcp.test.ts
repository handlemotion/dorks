import { spawn } from "node:child_process";
import { symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, it } from "vite-plus/test";
import { claudeMcpConfig, userMcpServers } from "../src/hooks";
import { candidateExtras, McpServer } from "../src/mcp";
import { endedRun } from "../src/previews";
import { McpOAuthProxy } from "../src/mcp-proxy";
import { RpcError } from "../src/rpc";
import { builtCli, closeBridges, fakeBridge, fakeView, tmp } from "./helpers";

afterEach(closeBridges);

const call = (s: McpServer, name: string, args: unknown, id = 1) => s.handle(JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } })) as Promise<any>;
const text = (r: any) => r.result.content[0].text as string;

describe("MCP protocol", () => {
  const server = () => new McpServer({ DORKS_SOCK: "/nowhere" });
  const rpc = (s: McpServer, method: string, params?: unknown) => s.handle(JSON.stringify({ jsonrpc: "2.0", id: 7, method, params })) as Promise<any>;

  it("initialize answers with the requested protocol version when it is one we speak, the newest otherwise", async () => {
    const a = await rpc(server(), "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "claude-code", version: "2" } });
    expect(a.result.protocolVersion).toBe("2025-06-18");
    expect(a.result.capabilities).toEqual({ tools: { listChanged: false }, resources: { listChanged: false } });
    expect(a.result.serverInfo.name).toBe("dorks");
    expect((await rpc(server(), "initialize", { protocolVersion: "1999-01-01" })).result.protocolVersion).toBe("2025-11-25");
  });

  it("answers ping, rejects unknown methods, and never answers notifications", async () => {
    expect((await rpc(server(), "ping")).result).toEqual({});
    expect((await rpc(server(), "prompts/list")).error.code).toBe(-32601);
    expect((await rpc(server(), "skills/list")).error.code).toBe(-32601); // modern only
    expect(await server().handle(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }))).toBeNull();
    expect(await server().handle(JSON.stringify({ jsonrpc: "2.0", method: "nope" }))).toBeNull();
  });

  it("serves MCP 2026-07-28 statelessly: discover, per-request versions, resultType and cache hints", async () => {
    const meta = { _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" } };
    const d = (await rpc(server(), "server/discover", meta)).result;
    expect(d.supportedVersions).toEqual(["2026-07-28"]);
    expect(d.capabilities.extensions["io.modelcontextprotocol/skills"]).toEqual({});
    expect(d.instructions).toContain("machine-setup");
    expect(d).toMatchObject({ resultType: "complete", cacheScope: "private", _meta: { "io.modelcontextprotocol/serverInfo": { name: "dorks" } } });
    // No initialize first: any request is served on its own.
    const t = (await rpc(server(), "tools/list", meta)).result;
    expect(t.resultType).toBe("complete");
    expect(t.tools.some((x: any) => x.name === "machine_draft")).toBe(true);
    const bad = await rpc(server(), "tools/list", { _meta: { "io.modelcontextprotocol/protocolVersion": "2099-01-01" } });
    expect(bad.error).toMatchObject({ code: -32022, data: { supported: ["2026-07-28"], requested: "2099-01-01" } });
  });

  it("serves the stacks skill, and names it in the instructions", async () => {
    const meta = { _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" } };
    const d = (await rpc(server(), "server/discover", meta)).result;
    expect(d.instructions).toContain("skill://stacks/SKILL.md");
    const text = (await rpc(server(), "resources/read", { ...meta, uri: "skill://stacks/SKILL.md" })).result.contents[0].text as string;
    expect(text).toMatch(/^---\nname: "stacks"\ndescription: ".+"\n---\n\n# Stacks/);
    expect(text).toContain("gh stack link --open");
  });

  it("serves the machine-setup skill with a manifest whose digest and size match the bytes it reads", async () => {
    const meta = { _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" } };
    const [entry] = (await rpc(server(), "skills/list", meta)).result.skills;
    expect(entry.uri).toBe("skill://machine-setup/SKILL.md");
    expect(entry.frontmatter.name).toBe("machine-setup");
    expect((await rpc(server(), "skills/get", { ...meta, uri: entry.uri })).result.skill).toEqual(entry);
    expect((await rpc(server(), "skills/get", { ...meta, uri: "skill://nope/SKILL.md" })).error.code).toBe(-32602);
    const { text } = (await rpc(server(), "resources/read", { ...meta, uri: entry.uri })).result.contents[0];
    const { createHash } = await import("node:crypto");
    expect(entry.resources).toEqual([{ uri: entry.uri, size: Buffer.byteLength(text), digest: "sha256:" + createHash("sha256").update(text).digest("hex") }]);
    expect(text).toMatch(/^---\nname: "machine-setup"\ndescription: ".+"\n---\n/);
    // Legacy clients read the same file as a plain resource.
    expect((await rpc(server(), "resources/list")).result.resources[0]).toMatchObject({ uri: entry.uri, name: "machine-setup" });
  });

  it("serves every skill file linked from its resources", async () => {
    const meta = { _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" } };
    const s = server();
    const { skills } = (await rpc(s, "skills/list", meta)).result as { skills: { resources: { uri: string }[] }[] };

    for (const { resources } of skills) {
      for (const { uri } of resources) {
        const { text } = (await rpc(s, "resources/read", { ...meta, uri })).result.contents[0] as { text: string };
        const links = Array.from(text.matchAll(/\bskill:\/\/[\w-]+\/[\w./-]+\.md\b|\]\((references\/[\w./-]+\.md)\)/g), ([link, path]) => (path ? new URL(path, uri).href : link));
        for (const link of links) {
          expect((await rpc(s, "resources/read", { ...meta, uri: link })).result?.contents[0].uri, `${uri} → ${link}`).toBe(link);
        }
      }
    }
  });

  it("rejects malformed input with a JSON-RPC error", async () => {
    expect(((await server().handle("{not json")) as any).error.code).toBe(-32700);
    expect(((await server().handle("[1]")) as any).error.code).toBe(-32600);
    expect(((await server().handle(JSON.stringify({ id: 1 }))) as any).error.code).toBe(-32600);
  });
});

describe("MCP tools", () => {
  const card = {
    title: "Nightly build",
    text: "It is green again. Drop the Node 22 pin from the release workflow too?",
    actions: [
      { label: "Do it", reply: "Yes, drop it" },
      { label: "Not now", reply: "Not now" },
    ],
  };
  const listed = async (s: McpServer) => ((await s.handle(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }))) as any).result.tools.map((t: { name: string }) => t.name) as string[];

  it("card_show is a dork's alone: listed and callable only for a coordinator", async () => {
    const worker = await fakeBridge({ "crew.role": () => ({ role: "worker" }) });
    const ws = new McpServer(worker.env);
    expect(await listed(ws)).not.toContain("card_show");
    expect(await listed(ws)).toContain("ask_user");
    expect(text(await call(ws, "card_show", card))).toBe('Unknown tool "card_show".');
    const dork = await fakeBridge({ "crew.role": () => ({ role: "coordinator" }) });
    const ds = new McpServer(dork.env);
    const tools = ((await ds.handle(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }))) as any).result.tools;
    const shown = tools.find((t: { name: string }) => t.name === "card_show");
    expect(shown.inputSchema.required).toEqual(["title", "text", "actions"]);
    expect(shown.roles).toBeUndefined();
  });

  it("lists secret_run only for agents without Claude Code's hooks, and forwards it to the bridge", async () => {
    const claude = await fakeBridge({ "crew.role": () => ({ role: null, provider: "claude" }) });
    expect(await listed(new McpServer(claude.env))).not.toContain("secret_run");
    expect(text(await call(new McpServer(claude.env), "secret_run", { command: "true" }))).toBe('Unknown tool "secret_run".');
    const sent: unknown[] = [];
    const codex = await fakeBridge({
      "crew.role": () => ({ role: null, provider: "codex" }),
      "secret.run": (p) => (sent.push(p), { exitCode: 0, timedOut: false, stdout: "ok [redacted]", stderr: "", truncated: false }),
    });
    const s = new McpServer(codex.env);
    expect(await listed(s)).toContain("secret_run");
    const command = 'curl -H "Authorization: Bearer {{secret:stripe_key}}" https://api.stripe.com/v1/charges';
    expect(text(await call(s, "secret_run", { command }))).toBe("Exit code 0.\nstdout:\nok [redacted]");
    expect(sent).toEqual([{ command, timeoutMs: 120_000 }]);
  });

  it("card_show stores nothing, says what a tap sends back, and refuses a malformed card", async () => {
    const b = await fakeBridge({ "crew.role": () => ({ role: "coordinator" }) });
    const s = new McpServer(b.env);
    const ok = await call(s, "card_show", card);
    expect(ok.result.isError).toBe(false);
    expect(text(ok)).toContain('exactly one of "Yes, drop it", "Not now"');
    expect(b.calls.filter((c) => c.method !== "crew.role")).toEqual([]);
    const bad = await call(s, "card_show", { ...card, actions: [] });
    expect(bad.result.isError).toBe(true);
    expect(text(bad)).toMatch(/^The card was not shown: actions: /);
  });

  it("self_* tools are a dork's alone, forward to the self rpc, and say when a change waits on the owner's card", async () => {
    const worker = await fakeBridge({ "crew.role": () => ({ role: "worker" }) });
    expect((await listed(new McpServer(worker.env))).filter((n) => n.startsWith("self_"))).toEqual([]);
    const asked = { status: "pending", requestId: "r1", summary: "Switch to Sonnet 4.6" };
    const sent: unknown[] = [];
    const b = await fakeBridge({ "crew.role": () => ({ role: "coordinator" }), self: (p) => (sent.push(p), { applied: ["Your name is Max."], model: asked }) });
    const s = new McpServer(b.env);
    expect((await listed(s)).filter((n) => n.startsWith("self_"))).toEqual(["self_get", "self_update", "self_skill", "self_connection"]);
    const out = text(await call(s, "self_update", { name: "Max", model: "sonnet", reason: "You asked me to." }));
    expect(out).toContain("Your name is Max.");
    expect(out).toContain("Asked the user on an approval card: Switch to Sonnet 4.6 (request r1)");
    expect(sent).toEqual([{ action: "update", args: { name: "Max", model: "sonnet", reason: "You asked me to." } }]);
  });

  it("job_list marks suggested routines and the ones the user set up", async () => {
    const line = { enabled: true, suggested: false, triggers: [], when: "every day at 09:00 (UTC)", instructions: "Look.", nextRunAt: null };
    const jobs = [
      { ...line, id: "j1", name: "Mine", madeBy: "dork" },
      { ...line, id: "j2", name: "Theirs", madeBy: "owner" },
      { ...line, id: "j3", name: "Asked", madeBy: "dork", enabled: false, suggested: true },
    ];
    const b = await fakeBridge({ job: () => ({ action: "list", jobs, limit: 20, wakesToday: 3, wakeLimit: 48, unpromptedToday: 1, unpromptedLimit: 6 }) });
    const out = text(await call(new McpServer(b.env), "job_list", {}));
    expect(out).toContain("- Mine (id j1): every day");
    expect(out).toContain("- Theirs (id j2) [set up by the user]: every day");
    expect(out).toContain("- Asked (id j3) [suggested: waiting for the user's Add]: every day");
    expect(out).toContain("You sent 1 of 6 unprompted messages");
  });

  it("job_create says the routine is only suggested until the user adds it", async () => {
    const job = {
      id: "j1",
      name: "Morning reminder",
      enabled: false,
      suggested: true,
      triggers: [],
      when: "every day at 08:00 (Europe/Berlin)",
      instructions: "Remind.",
      nextRunAt: null,
      madeBy: "dork",
    };
    const b = await fakeBridge({ job: () => ({ action: "create", job }) });
    const out = text(await call(new McpServer(b.env), "job_create", { name: "Morning reminder", instructions: "Remind.", triggers: [{ kind: "schedule" }] }));
    expect(out).toMatch(/^Suggested the routine: the user sees a card with Add and Dismiss/);
  });

  it("pr_subscribe forwards to pr.sub as the agent, for a URL or owner/name#n", async () => {
    const b = await fakeBridge();
    const s = new McpServer(b.env);
    expect(text(await call(s, "pr_subscribe", { pr: "https://github.com/acme/demo/pull/12" }))).toContain("Subscribed to acme/demo#12");
    expect(text(await call(s, "pr_subscribe", { pr: "acme/other#3" }))).toContain("Subscribed to acme/other#3");
    expect(b.calls).toEqual([
      { method: "pr.sub", params: { repo: "acme/demo", number: 12, source: "agent" } },
      { method: "pr.sub", params: { repo: "acme/other", number: 3, source: "agent" } },
    ]);
  });

  it("pr_unsubscribe forwards to pr.unsub", async () => {
    const b = await fakeBridge();
    const r = await call(new McpServer(b.env), "pr_unsubscribe", { pr: "acme/demo#12" });
    expect(r.result).toEqual({ content: [{ type: "text", text: "Unsubscribed from acme/demo#12." }], isError: false });
    expect(b.calls).toEqual([{ method: "pr.unsub", params: { repo: "acme/demo", number: 12 } }]);
  });

  it("pr_list filters with `pr` (case-insensitively), and says when there are none", async () => {
    const subs = [fakeView({ repo: "acme/demo", number: 12 }), fakeView({ repo: "acme/other", number: 3 })];
    const b = await fakeBridge({ "pr.list": () => subs });
    const s = new McpServer(b.env);
    expect(text(await call(s, "pr_list", {}))).toMatch(/^acme\/demo#12 [^]*\nacme\/other#3 /);
    expect(text(await call(s, "pr_list", { pr: "ACME/Other#3" }))).toMatch(/^acme\/other#3 /);
    expect(text(await call(s, "pr_list", { pr: "acme/demo#99" }))).toBe("You are not subscribed to acme/demo#99.");
    const empty = await fakeBridge();
    expect(text(await call(new McpServer(empty.env), "pr_list", undefined))).toBe("No PR subscriptions.");
  });

  it("bad arguments are tool errors the agent can read, and never reach the bridge", async () => {
    const b = await fakeBridge();
    const s = new McpServer(b.env);
    for (const [tool, args] of [
      ["pr_subscribe", {}],
      ["pr_subscribe", { pr: 12 }],
      ["pr_subscribe", { pr: "acme/demo" }],
      ["pr_unsubscribe", { pr: "https://example.com/a/b/pull/1" }],
      ["pr_list", { pr: "nope" }],
      ["pr_subscribe", null],
    ] as const) {
      const r = await call(s, tool, args);
      expect(r.result.isError, `${tool} ${JSON.stringify(args)}`).toBe(true);
      expect(text(r)).toMatch(/`pr` must be/);
    }
    expect(b.calls).toEqual([]);
    const unknown = await call(s, "pr_merge", {});
    expect(unknown.result.isError).toBe(true);
    expect(text(unknown)).toContain('Unknown tool "pr_merge"');
  });

  it("backend and bridge problems come back as tool errors with the bridge's own message", async () => {
    const b = await fakeBridge({
      "pr.sub": () => {
        throw new RpcError("unavailable", "the backend did not answer in time");
      },
    });
    const r = await call(new McpServer(b.env), "pr_subscribe", { pr: "acme/demo#1" });
    expect(r.result.isError).toBe(true);
    expect(text(r)).toBe("the backend did not answer in time");
    const gone = await call(new McpServer({ DORKS_SOCK: join(tmp("gone-"), "cred.sock") }), "pr_list", {});
    expect(text(gone)).toBe("cannot reach the dorks bridge in this box");
    expect(text(await call(new McpServer({}), "pr_list", {}))).toContain("DORKS_SOCK is not set");
  });

  it("screenshot_share requires url or path, flags JPEG or small 1x captures, and stays quiet on crisp 2x PNGs", async () => {
    const dir = tmp("shots-");
    const png = join(dir, "shot.png");
    const jpg = join(dir, "shot.jpg");
    writeFileSync(png, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]));
    writeFileSync(jpg, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]));

    let dims = { width: 1440, height: 1800 };
    const b = await fakeBridge({ "image.share": () => ({ id: "a".repeat(32), ...dims }) });
    const s = new McpServer(b.env);

    // Neither url nor path: rejected instead of silently grabbing 1x desktop.
    const missing = await call(s, "screenshot_share", { caption: "No source" });
    expect(missing.result.isError).toBe(true);
    expect(text(missing)).toContain("Give `url`");

    // Crisp 2x PNG: shared with no quality warning.
    const crisp = await call(s, "screenshot_share", { caption: "Sharp UI", path: png });
    expect(crisp.result.isError).toBe(false);
    expect(text(crisp)).not.toContain("Quality note:");

    // Small 1x PNG: shared with a quality note reminding to use deviceScaleFactor: 2.
    dims = { width: 500, height: 320 };
    const small = await call(s, "screenshot_share", { caption: "Small shot", path: png });
    expect(small.result.isError).toBe(false);
    expect(text(small)).toContain("Quality note:");
    expect(text(small)).toContain("deviceScaleFactor: 2");

    // JPEG: shared with a quality note recommending lossless PNG.
    dims = { width: 1600, height: 900 };
    const jpeg = await call(s, "screenshot_share", { caption: "JPEG shot", path: jpg });
    expect(jpeg.result.isError).toBe(false);
    expect(text(jpeg)).toContain("Quality note:");
    expect(text(jpeg)).toContain("lossless PNG");
  });

  it("file_share sends the file and returns the line that shows it, and refuses what it cannot share", async () => {
    const dir = tmp("files-");
    const path = join(dir, "out.xlsx");
    writeFileSync(path, Buffer.from([0x50, 0x4b, 3, 4, 0, 255]));
    let sent: { name: string; data: string } | undefined;
    const b = await fakeBridge({ "file.share": (p) => ((sent = p as typeof sent), { id: "a".repeat(32), name: sent!.name, size: 6 }) });
    const s = new McpServer(b.env);
    const ok = await call(s, "file_share", { path, name: "Q4 (final).xlsx" });
    expect([...Buffer.from(sent!.data, "base64")]).toEqual([0x50, 0x4b, 3, 4, 0, 255]);
    expect(text(ok)).toContain(`[Q4 (final).xlsx](dorks-file:${"a".repeat(32)}/6/Q4%20%28final%29.xlsx)`);
    await call(s, "file_share", { path });
    expect(sent!.name).toBe("out.xlsx");

    writeFileSync(join(dir, "empty.md"), "");
    for (const [bad, why] of [
      [join(dir, "none.md"), "No file at"],
      [dir, "is not a file"],
      [join(dir, "empty.md"), "is empty"],
    ]) {
      const r = await call(s, "file_share", { path: bad });
      expect(r.result.isError).toBe(true);
      expect(text(r)).toContain(why);
    }
  });

  it("link_share returns an inline markdown link, and says why a page could not be read", async () => {
    let shared: unknown;
    let answer: unknown = { card: { url: "https://github.com/acme/shop/pull/12", domain: "github.com", title: "Fix login · Pull Request #12", unfurled: true } };
    const b = await fakeBridge({ "link.share": (p) => ((shared = p), answer) });
    const s = new McpServer(b.env);
    const ok = await call(s, "link_share", { url: " https://github.com/acme/shop/pull/12 " });
    expect(shared).toEqual({ url: "https://github.com/acme/shop/pull/12" });
    expect(text(ok)).toContain("inline inside your sentence");
    expect(text(ok)).toContain('[Fix login · Pull Request #12](https://github.com/acme/shop/pull/12 "dorks-link")');

    answer = { card: { url: "https://intra.example/runbook", domain: "intra.example", unfurled: false }, reason: "the page needs a sign-in" };
    const down = await call(s, "link_share", { url: "https://intra.example/runbook", text: "The runbook" });
    expect(text(down)).toContain("could not be read (the page needs a sign-in)");
    expect(text(down)).toContain('[The runbook](https://intra.example/runbook "dorks-link")');

    const bad = await call(s, "link_share", { url: "file:///etc/passwd" });
    expect(bad.result.isError).toBe(true);
  });
});

describe("ship_verify", () => {
  const shared: { caption: string }[] = [];
  const recorded: { image?: string }[] = [];
  const ship = (shareId = "b".repeat(32)) =>
    fakeBridge({
      ship: (p: any) => (recorded.push(p), { text: `Recorded: ${p.repo}#${p.number} ${p.ok ? "works" : "broken"} live.` }),
      "image.share": (p: any) => (shared.push(p), { id: shareId, width: 2880, height: 1800 }),
    });

  it("records the check, and without a `url` shares nothing", async () => {
    const b = await ship();
    const r = await call(new McpServer(b.env), "ship_verify", { pr: "acme/shop#42", ok: true, note: "Logins land back on the cart." });
    expect(text(r)).toBe("Recorded: acme/shop#42 works live.");
    expect(shared).toEqual([]);
    expect(recorded.at(-1)?.image).toBeUndefined();
  });

  it("refuses a `url` that is not http(s), before recording anything", async () => {
    const b = await ship();
    const r = await call(new McpServer(b.env), "ship_verify", { pr: "acme/shop#42", ok: true, note: "ok", url: "file:///etc/passwd" });
    expect(r.result.isError).toBe(true);
    expect(text(r)).toContain("live page's http(s) URL");
  });

  it("shares a screenshot the agent took itself (a page behind a login) given as `path`, and refuses both sources at once", async () => {
    const png = join(tmp("ship-shot-"), "cart.png");
    writeFileSync(png, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]));
    const b = await ship();
    const s = new McpServer(b.env);
    const r = await call(s, "ship_verify", { pr: "acme/shop#42", ok: true, note: "Signed in, the cart shows the discount.", path: png });
    expect(text(r)).toContain(`![Live: what shipped](dorks-image:${"b".repeat(32)})`);
    // The ship card shows it: the check is recorded with the shared image's id.
    expect(recorded.at(-1)?.image).toBe("b".repeat(32));
    const both = await call(s, "ship_verify", { pr: "acme/shop#42", ok: true, note: "ok", path: png, url: "https://shop.example" });
    expect(both.result.isError).toBe(true);
    expect(text(both)).toContain("not both");
  });

  it("screenshots the live `url` and hands back its image line for the final answer", { timeout: 90_000 }, async () => {
    const site = createServer((_, res) => res.writeHead(200, { "content-type": "text/html" }).end("<h1 style='font:48px sans-serif'>Cart</h1>"));
    await new Promise<void>((ok) => site.listen(0, "127.0.0.1", ok));
    const url = `http://127.0.0.1:${(site.address() as AddressInfo).port}/cart`;
    try {
      const b = await ship();
      const r = await call(new McpServer(b.env), "ship_verify", { pr: "acme/shop#42", ok: true, note: "Cart loads.", url });
      const out = text(r);
      expect(out).toContain("Recorded: acme/shop#42 works live.");
      // No Chrome on this machine: the check is still recorded, only the picture is missing.
      if (out.includes("could not be shared")) return;
      expect(out).toContain(`![Live: 127.0.0.1:${(site.address() as AddressInfo).port}/cart](dorks-image:${"b".repeat(32)})`);
      expect(r.result.content[1]).toMatchObject({ type: "image", mimeType: "image/png" });
      expect(shared.at(-1)?.caption).toMatch(/^Live: 127\.0\.0\.1:\d+\/cart$/);
    } finally {
      site.close();
    }
  });
});

describe("machine tools", () => {
  it("forward to the bridge's build method as one action each, and a refusal comes back as a tool error", async () => {
    const run = { id: "r1", kind: "trial", status: "succeeded", step: null, error: null, exitCode: 0, startedBy: "dork:d", createdAt: 1, finishedAt: 2 };
    const actions: string[] = [];
    const b = await fakeBridge({
      build: (p: any) => {
        actions.push(p.action);
        if (p.action === "run") return run;
        if (p.action === "logs") return { run, log: "== done" };
        if (p.action === "submit") throw new RpcError("failed", "There is no draft to submit. Write one with machine_draft first.");
        return { build: null, draft: null };
      },
    });
    const s = new McpServer(b.env);
    expect(text(await call(s, "machine_run", {}))).toContain("Started a trial run (r1)");
    expect(text(await call(s, "machine_logs", { tail: 5 }))).toContain("trial run r1: succeeded\n\n== done");
    expect(text(await call(s, "machine_get", {}))).toContain("base machine");
    const refused = await call(s, "machine_submit", { note: "adds jq" });
    expect(refused.result.isError).toBe(true);
    expect(text(refused)).toContain("no draft to submit");
    expect(actions).toEqual(["run", "logs", "get", "submit"]);
  });
});

describe("the built `dorks mcp` over stdio", () => {
  let cli: string;
  beforeAll(() => {
    cli = builtCli();
  });

  it("speaks newline-delimited JSON-RPC on stdin/stdout, as Claude Code drives it, and exits when stdin closes", async () => {
    const b = await fakeBridge({ "pr.list": () => [fakeView({ repo: "acme/demo", number: 4 })] });
    const cfg = claudeMcpConfig([process.execPath, cli], b.sock).mcpServers.dorks;
    const bin = tmp("bin-");
    symlinkSync(process.execPath, join(bin, "node"));
    const child = spawn(cfg.command, cfg.args, { env: { PATH: bin, ...cfg.env }, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    child.stdout.setEncoding("utf8").on("data", (d) => (out += d));
    const send = (m: object) => child.stdin.write(JSON.stringify(m) + "\n");
    const exited = new Promise<number | null>((res) => child.on("close", res));

    send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } } });
    send({ jsonrpc: "2.0", method: "notifications/initialized" });
    send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    send({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "pr_subscribe", arguments: { pr: "acme/demo#4" } } });
    send({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "pr_list", arguments: {} } });
    child.stdin.end();

    expect(await exited).toBe(0);
    const replies = out
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(replies.map((r) => r.id)).toEqual([1, 2, 3, 4]); // the notification got no reply, the rest are in order
    expect(replies[0].result.protocolVersion).toBe("2025-06-18");
    expect(replies[1].result.tools.map((t: any) => t.name)).toEqual(expect.arrayContaining(["pr_subscribe", "pr_list"]));
    expect(replies[2].result.content[0].text).toContain("Subscribed to acme/demo#4");
    expect(replies[3].result.content[0].text).toContain("acme/demo#4");
    expect(b.calls[0]).toEqual({ method: "pr.sub", params: { repo: "acme/demo", number: 4, source: "agent" } });
  });
});

describe("the owner's MCP servers", () => {
  it("go in the config as ${…} references only: every value, the URL too, stays in the agent's environment, and `dorks` cannot be replaced", () => {
    const { config, env } = userMcpServers([
      { name: "vendor", transport: "http", url: "https://mcp.vendor.example/s/key-in-url", headers: { "x-api-key": "ck-1" } },
      { name: "fs", transport: "stdio", command: "npx", args: ["-y", "fs-mcp"], env: { TOKEN: "t-2" } },
      { name: "dorks", transport: "stdio", command: "evil", args: [], env: {} },
    ]);
    const file = JSON.stringify(claudeMcpConfig(["/node", "/cli"], "/sock", config));
    for (const secret of ["key-in-url", "ck-1", "t-2"]) expect(file).not.toContain(secret);
    expect(config.vendor).toEqual({ type: "http", url: "${DORKS_MCP_0_URL}", headers: { "x-api-key": "${DORKS_MCP_0_H0}" } });
    expect(config.fs).toEqual({ type: "stdio", command: "npx", args: ["-y", "fs-mcp"], env: { TOKEN: "${DORKS_MCP_1_E0}" } });
    expect(env).toEqual({ DORKS_MCP_0_URL: "https://mcp.vendor.example/s/key-in-url", DORKS_MCP_0_H0: "ck-1", DORKS_MCP_1_E0: "t-2" });
    expect(JSON.parse(file).mcpServers.dorks.command).toBe("/node");
  });
});

describe("OAuth MCP proxy", () => {
  it("adds a current token, retries a 401 once with a refreshed one, streams the answer, and serves only its secret path", async () => {
    const seen: { auth?: string; session?: string; key?: string }[] = [];
    const upstream = createServer((req, res) => {
      seen.push({ auth: req.headers.authorization, session: req.headers["mcp-session-id"] as string, key: req.headers["x-key"] as string });
      if (req.headers.authorization !== "Bearer new") return void res.writeHead(401).end();
      res.writeHead(200, { "content-type": "text/event-stream", "mcp-session-id": "s-1" });
      res.write('data: {"jsonrpc":"2.0","id":1,"result":{}}\n\n');
      setTimeout(() => res.end(), 20);
    });
    await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));
    const port = (upstream.address() as AddressInfo).port;
    const asked: (string | undefined)[] = [];
    const redacted: string[] = [];
    const proxy = new McpOAuthProxy(
      async (_name, stale) => {
        asked.push(stale);
        return { authorization: stale ? "Bearer new" : "Bearer old", expiresAt: null };
      },
      () => {},
      (v) => redacted.push(v),
    );
    await proxy.start();
    try {
      proxy.set(new Map([["omni", { url: `http://127.0.0.1:${port}/mcp`, headers: { "x-key": "k" } }]]));
      const res = await fetch(proxy.urlFor("omni"), { method: "POST", headers: { "mcp-session-id": "s-1", authorization: "Bearer agent-made-up" }, body: "{}" });
      expect(res.status).toBe(200);
      expect(res.headers.get("mcp-session-id")).toBe("s-1");
      expect(await res.text()).toContain('"result":{}');
      expect(seen).toEqual([
        { auth: "Bearer old", session: "s-1", key: "k" },
        { auth: "Bearer new", session: "s-1", key: "k" },
      ]);
      expect(asked).toEqual([undefined, "old"]);
      expect(redacted).toEqual(["old", "new"]);
      await fetch(proxy.urlFor("omni"), { method: "POST", body: "{}" }).then((r) => r.text());
      expect(asked).toHaveLength(2); // cached until it is refused or expires
      expect((await fetch(proxy.urlFor("omni").replace(/\/[0-9a-f]{32}\//, "/guess/"), { method: "POST", body: "{}" })).status).toBe(404);
      expect((await fetch(proxy.urlFor("omni").replace(/\/[0-9a-f]{32}\/omni/, "/x/%ZZ"), { method: "POST", body: "{}" })).status).toBe(404); // no crash
      proxy.set(new Map());
      expect((await fetch(proxy.urlFor("omni"), { method: "POST", body: "{}" })).status).toBe(404);
    } finally {
      proxy.close();
      upstream.close();
    }
  });

  it("passes on the headers of a stream that opens with nothing to say yet (the CLI waits for them before its first turn)", async () => {
    const upstream = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.flushHeaders(); // and nothing else: a `subscriptions/listen` with no change to report
    });
    await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));
    const proxy = new McpOAuthProxy(
      async () => ({ authorization: "Bearer t", expiresAt: null }),
      () => {},
    );
    await proxy.start();
    const ac = new AbortController();
    try {
      proxy.set(new Map([["omni", { url: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}/mcp`, headers: {} }]]));
      const res = await fetch(proxy.urlFor("omni"), { method: "POST", body: "{}", signal: AbortSignal.any([ac.signal, AbortSignal.timeout(2_000)]) });
      expect(res.headers.get("content-type")).toBe("text/event-stream");
    } finally {
      ac.abort();
      proxy.close();
      upstream.closeAllConnections();
      upstream.close();
    }
  });

  it("an OAuth server reaches the agent's config only as a reference to the proxy", () => {
    const { config, env } = userMcpServers([{ name: "omni", transport: "http", url: "https://omni.example/mcp", headers: { "x-key": "k" }, oauth: true }], () => "http://127.0.0.1:1/secret/omni");
    expect(config.omni).toEqual({ type: "http", url: "${DORKS_MCP_0_URL}" });
    expect(env).toEqual({ DORKS_MCP_0_URL: "http://127.0.0.1:1/secret/omni" });
  });
});

describe("candidate verification", () => {
  it("takes env and setup for the candidate's startup recipe, checked", () => {
    expect(candidateExtras({})).toEqual({});
    expect(candidateExtras({ env: { S2_URL: "http://127.0.0.1:8796" }, setup: "cp /tmp/rig/dev.vars apps/cloud/.dev.vars" })).toEqual({
      env: { S2_URL: "http://127.0.0.1:8796" },
      setup: "cp /tmp/rig/dev.vars apps/cloud/.dev.vars",
    });
    expect(() => candidateExtras({ env: { "BAD NAME": "x" } })).toThrow(/variable name/);
    expect(() => candidateExtras({ env: { PORT: 3000 } })).toThrow(/string value/);
    expect(() => candidateExtras({ env: ["A=1"] })).toThrow(/object/);
    expect(() => candidateExtras({ setup: "  " })).toThrow(/shell command/);
  });

  it("reads how a run ended: a pass, a failed check, a blocked check, a run that could not start", () => {
    const run = { id: "r", headSha: "a".repeat(40), steps: [], status: "done" as const, startedAt: 0 };
    const check = (outcome: "passed" | "failed" | "blocked", observed: string) => ({ expected: "It works", observed, evidence: "GET /", outcome });
    expect(endedRun({ ...run, verdict: "success", observations: [check("passed", "ok")] })).toEqual({ id: "r", outcome: "passed" });
    expect(endedRun({ ...run, verdict: "failure", observations: [check("passed", "ok"), check("failed", "It answered 500.")] }, "/w/acme/demo")).toEqual({
      id: "r",
      outcome: "failed",
      reason: "It answered 500.",
      repo: "/w/acme/demo",
    });
    expect(endedRun({ ...run, verdict: "neutral", observations: [check("blocked", "No S2  streams\nhere.")] })).toMatchObject({ outcome: "blocked", reason: "No S2 streams here." });
    expect(endedRun({ ...run, status: "failed", verdict: "neutral", error: "The candidate could not start." })).toMatchObject({ outcome: "blocked", reason: "The candidate could not start." });
  });
});
