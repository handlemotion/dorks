import { describe, expect, it } from "vite-plus/test";
import { BridgeSession } from "../src/http/bridgeWs";
import { updateSettings } from "../src/services/settings";
import { WsTransport, type Accept, type BridgeSocket, type CommandEntry } from "../../../infra/bridge/src/transport";
import { ev, harness, type Harness } from "./harness";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Workspace } from "../../../infra/bridge/src/workspace";
import { readWorkspaceFile, workspaceRoots, workspaceTree, writeWorkspaceFile } from "../src/services/workspace";

// The real bridge transport (infra/bridge) talking to the real session and services, joined by an in-process "socket".

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));
const until = async (cond: () => boolean, what: string, ms = 2000) => {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error(`timeout: ${what}`);
    await tick(2);
  }
};

/**
 * The server dialing the bridge, in process: each `dial()` opens one "socket" whose server end is a real BridgeSession expecting
 * `expected` and whose bridge end goes to the transport's acceptor.
 */
function loopback(h: Harness, expected: string) {
  let onSocket: ((ws: BridgeSocket) => void) | undefined;
  const accept: Accept = (cb) => {
    onSocket = cb;
    return () => void (onSocket = undefined);
  };
  const sockets: { end(code: number): void; closedWith?: number }[] = [];
  const dial = () => {
    let closed = false;
    const bridgeEnd: BridgeSocket & { readyState: number } = {
      readyState: 1,
      onmessage: null,
      onclose: null,
      send: (t) => void setTimeout(() => !closed && session.onMessage(t), 0),
      close: (code = 1000) => pair.end(code),
    };
    const pair = {
      closedWith: undefined as number | undefined,
      end(code: number) {
        if (closed) return;
        closed = true;
        pair.closedWith = code;
        bridgeEnd.readyState = 3;
        session.close();
        setTimeout(() => bridgeEnd.onclose?.({ code }), 0);
      },
    };
    const session = new BridgeSession(h.app, { send: (t) => void setTimeout(() => !closed && bridgeEnd.onmessage?.({ data: t }), 0), close: (code) => pair.end(code) }, expected);
    sockets.push(pair);
    onSocket?.(bridgeEnd);
    session.open();
    return pair;
  };
  return { accept, dial, sockets };
}

async function setup(state: Parameters<Harness["seed"]>[0], over: Parameters<Harness["seed"]>[1] = {}) {
  const h = harness({ config: { boxProvider: "sim", simHostKey: "k" } });
  const id = h.seed(state, over);
  const { accept, dial, sockets } = loopback(h, id);
  const t = new WsTransport(accept, id, await h.secret(id));
  dial();
  return { h, id, t, dial, sockets };
}

describe("bridge socket: the handshake", () => {
  it("a bridge with a wrong secret is refused, and so is one for another dork, or an unknown or deleting one", async () => {
    const h = harness({ config: { boxProvider: "sim", simHostKey: "k" } });
    const id = h.seed("waking");
    const other = h.seed("waking");
    const refused = async (expected: string, as: string, secret: string) => {
      const { accept, dial } = loopback(h, expected);
      const t = new WsTransport(accept, as, secret);
      const pair = dial();
      await until(() => pair.closedWith !== undefined, "server hangs up");
      await t.close();
      return pair.closedWith;
    };
    expect(await refused(id, id, "0".repeat(64))).toBe(4403);
    expect(await refused(id, other, await h.secret(other))).toBe(4403); // a valid bridge, but not the one this socket was opened to
    expect(await refused("no-such-dork", "no-such-dork", await h.secret("no-such-dork"))).toBe(4403);
    h.app.db.run("UPDATE dorks SET deleting = 1 WHERE id = ?", id);
    expect(await refused(id, id, await h.secret(id))).toBe(4403);
  });

  it("the bridge never sends its secret, and closes on a server that cannot prove it holds it", async () => {
    const h = harness({ config: { boxProvider: "sim", simHostKey: "k" } });
    const id = h.seed("waking");
    const secret = await h.secret(id);
    let onSocket: ((ws: BridgeSocket) => void) | undefined;
    const t = new WsTransport((cb) => ((onSocket = cb), () => {}), id, secret);
    const sent: string[] = [];
    let closedWith: number | undefined;
    const ws: BridgeSocket = { readyState: 1, onmessage: null, onclose: null, send: (x) => void sent.push(x), close: (code) => void (closedWith = code) };
    onSocket!(ws);
    ws.onmessage!({ data: JSON.stringify({ t: "hello", nonce: "a".repeat(64) }) });
    await until(() => sent.length === 1, "auth frame");
    expect(JSON.parse(sent[0])).toMatchObject({ t: "auth", dorkId: id });
    expect(sent[0]).not.toContain(secret);
    ws.onmessage!({ data: JSON.stringify({ t: "auth_ok", proof: "b".repeat(64) }) });
    await until(() => closedWith !== undefined, "bridge hangs up");
    expect(closedWith).toBe(1008);
    await t.close();
  });
});

describe("bridge socket: rpc", () => {
  it("connect reports the stored bseq and queues configure; the snapshot carries it as a fetch marker, never a secret", async () => {
    const { h, id, t } = await setup("waking", { bridgeSeq: 7 });
    const seen: CommandEntry[][] = [];
    const off = t.subscribeCommands(
      (c) => seen.push(c),
      () => {},
    );
    expect((await t.connect()).afterBridgeSeq).toBe(7);
    await until(() => seen.some((c) => c.some((e) => e.frame.t === "fetch_configure")), "configure marker");
    expect(JSON.stringify(seen)).not.toContain("secret");
    off();
    await t.close();
    expect(h.state(id)).toBe("waking");
  });

  it("a sleeping dork cannot connect", async () => {
    const { t } = await setup("sleeping");
    const err = await t.connect().catch((e) => e);
    expect(t.isSleeping(err)).toBe(true);
    await t.close();
  });

  it("configure returns the secrets over the socket only", async () => {
    const { h, id, t } = await setup("waking", { provider: "claude", repo: "o/r" });
    h.gh.token = "gh-token-abc";
    await updateSettings(h.app, { claudeToken: "claude-token-xyz", githubConnected: true });
    await h.app.db.tx(() => {});
    const { setSecret } = await import("../src/services/settings");
    await setSecret(h.app, "DEPLOY_TOKEN", "dp-123");
    const { putMcpServer } = await import("../src/services/mcpServers");
    await putMcpServer(h.app, "linear", { transport: "http", url: "https://mcp.linear.app/mcp", headers: { Authorization: "Bearer lin-456" } });
    const cfg = await t.configure();
    expect(cfg?.mcpServers).toEqual([{ name: "linear", transport: "http", url: "https://mcp.linear.app/mcp", headers: { Authorization: "Bearer lin-456" } }]);
    expect(cfg).toMatchObject({ t: "configure", provider: "claude", repo: { fullName: "o/r", branch: "agent/x" }, ghToken: "gh-token-abc", resumeSessionId: null });
    expect(cfg?.env).toEqual({ CLAUDE_CODE_OAUTH_TOKEN: "claude-token-xyz", DEPLOY_TOKEN: "dp-123" });
    // Nothing secret was written to a command row or an event.
    const dump = JSON.stringify([h.cmds(id), h.events(id), h.app.db.all("SELECT * FROM commands")]);
    expect(dump).not.toContain("claude-token-xyz");
    expect(dump).not.toContain("gh-token-abc");
    expect(JSON.stringify([dump, h.app.db.all("SELECT * FROM mcp_servers")])).not.toContain("lin-456");
    expect(await t.ghToken()).toBe("gh-token-abc");
    await t.close();
  });

  it.each(["local", "cloud"] as const)("configures a local-only MCP server for local dorks (%s session)", async (location) => {
    const { h, id, t } = await setup("waking");
    h.app.db.run("UPDATE dorks SET location = ? WHERE id = ?", location, id);
    h.gh.token = "gh-token-abc";
    await updateSettings(h.app, { claudeToken: "claude-token-xyz", githubConnected: true });
    const { putMcpServer } = await import("../src/services/mcpServers");
    const url = "http://127.0.0.1:3845/mcp";
    await putMcpServer(h.app, "figma-desktop", { transport: "http", url, localOnly: true });
    try {
      const cfg = await t.configure();
      expect(cfg).not.toBeNull();
      const expected = location === "local" ? [{ name: "figma-desktop", transport: "http", url, headers: {} }] : undefined;
      expect(cfg?.mcpServers).toEqual(expected);
    } finally {
      await t.close();
    }
  });

  it("configure is refused for an archived dork", async () => {
    const { h, t } = await setup("idle", { archived: true });
    await updateSettings(h.app, { claudeToken: "c", githubConnected: true });
    expect(await t.configure()).toBeNull();
    await t.close();
  });

  it("push applies frames and reports a gap; errors are typed", async () => {
    const { t } = await setup("working");
    expect(await t.push([ev(1) as never, ev(2) as never])).toEqual({ ok: true });
    expect(await t.push([ev(5) as never])).toEqual({ ok: false, expectedBseq: 3 });
    const many = Array.from({ length: 501 }, (_, i) => ev(i + 3) as never);
    const err = await t.push(many).catch((e) => e);
    expect(t.errorCode(err)).toBe("too_many_frames");
    await t.close();
  });

  it("PR subscriptions: subscribe/unsubscribe rpc and the pushed list", async () => {
    const { h, id, t } = await setup("working");
    const lists: unknown[] = [];
    const off = t.subscribeSubscriptions(
      (v) => lists.push(v),
      () => {},
    );
    await t.subscribePr({ repo: "O/R", number: 7 }, "auto");
    await until(() => lists.some((l) => Array.isArray(l) && l.length === 1), "subscription list");
    expect((lists.at(-1) as { repo: string; number: number }[])[0]).toMatchObject({ repo: "o/r", number: 7, source: "auto", status: "active" });
    expect(h.events(id).some((e) => e.body.type === "pr_opened")).toBe(true);
    await t.unsubscribePr({ repo: "o/r", number: 7 });
    await until(() => (lists.at(-1) as unknown[]).length === 0, "list emptied");
    off();
    await t.close();
  });
});

describe("bridge socket: a whole turn through the real transport", () => {
  it("message -> snapshot -> ack -> events -> turn_idle, and the snapshot follows every change", async () => {
    const { h, id, t } = await setup("waking");
    const snaps: CommandEntry[][] = [];
    t.subscribeCommands(
      (c) => snaps.push(c),
      () => {},
    );
    await t.connect();
    h.sendMessage(id, "do the thing"); // while waking: queued, not delivered
    await tick(20);
    expect(snaps.at(-1)?.map((c) => c.frame.t)).toEqual(["fetch_configure"]);
    await t.push([{ t: "ready" }]);
    await until(() => snaps.at(-1)?.some((c) => c.frame.t === "user_message") ?? false, "message delivered once ready");
    const msg = snaps.at(-1)!.find((c) => c.frame.t === "user_message")!;
    expect(msg.frame).toMatchObject({ t: "user_message", text: "do the thing" });
    await t.push([
      { t: "ack", id: msg.cid } as never,
      ev(1) as never,
      { t: "event", bseq: 2, raw: { type: "result", duration_ms: 5, is_error: false } } as never,
      { t: "event", bseq: 3, raw: { type: "system", subtype: "session_state_changed", state: "idle" } } as never,
    ]);
    await until(() => h.state(id) === "idle", "idle after the turn");
    await until(() => snaps.at(-1)?.every((c) => c.frame.t !== "user_message") ?? false, "acked message gone from the snapshot");
    expect(h.events(id).map((e) => e.body.type)).toContain("turn_complete");
    await t.close();
  });

  it("a dropped socket reconnects, fires onReconnect, and the snapshot is re-sent", async () => {
    const { h, id, t, dial, sockets } = await setup("waking");
    const snaps: CommandEntry[][] = [];
    let reconnects = 0;
    t.onReconnect(() => reconnects++);
    t.subscribeCommands(
      (c) => snaps.push(c),
      () => {},
    );
    await t.connect();
    await until(() => snaps.length > 0, "first snapshot");
    const before = snaps.length;
    h.sendMessage(id, "queued while away");
    sockets[0].end(1006); // the connection dropped; the server dials again
    dial();
    await until(() => reconnects === 1, "reconnect", 5000);
    await until(() => snaps.length > before, "snapshot after reconnect");
    expect(await t.connect()).toEqual({ afterBridgeSeq: 0 });
    await t.close();
  });
});

describe("bridge socket: the Files tab's calls", () => {
  it("reads and saves a checkout through the bridge; a stale save is a typed conflict, and a sleeping dork is never asked", async () => {
    const { h, id, t } = await setup("idle");
    const work = mkdtempSync(join(tmpdir(), "files-tab-"));
    const repo = join(work, "acme/web");
    mkdirSync(join(repo, "src"), { recursive: true });
    const env = { ...process.env, HOME: work, GIT_CONFIG_NOSYSTEM: "1" };
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo, env });
    writeFileSync(join(repo, "src/app.ts"), "export const a = 1\n");
    const ws = new Workspace({ workDir: work, primary: () => repo, baseEnv: env, runAs: null });
    t.onCall((op, args) => ws.call(op, args));
    await t.connect();

    expect(await workspaceRoots(h.app, id)).toEqual({ roots: [{ id: "acme/web", name: "acme/web", branch: "main", primary: true }] });
    expect((await workspaceTree(h.app, id, "acme/web")).status).toEqual([{ path: "src/app.ts", status: "untracked" }]);
    const file = await readWorkspaceFile(h.app, id, "acme/web", "src/app.ts");
    if (file.kind !== "text") throw new Error("expected text");
    await writeWorkspaceFile(h.app, id, "acme/web", "src/app.ts", "export const a = 2\n", file.sha);
    expect(readFileSync(join(repo, "src/app.ts"), "utf8")).toBe("export const a = 2\n");
    await expect(writeWorkspaceFile(h.app, id, "acme/web", "src/app.ts", "stale", file.sha)).rejects.toMatchObject({ error: { code: "conflict" } });
    await expect(readWorkspaceFile(h.app, id, "acme/web", "../../etc/passwd")).rejects.toMatchObject({ error: { code: "invalid" } });

    h.app.db.run("UPDATE dorks SET state = 'sleeping' WHERE id = ?", id);
    await expect(workspaceRoots(h.app, id)).rejects.toMatchObject({ error: { code: "sleeping" } });
    await t.close();
  });
});

describe("bridge socket: a hostile bridge", () => {
  it("cannot make the server buffer answers without bound: re-asking for one large image closes the socket", async () => {
    const { proof } = await import("@dorks/shared");
    const { OUTBOUND_BYTES_PER_MINUTE } = await import("../src/http/bridgeWs");
    const h = harness({ config: { boxProvider: "sim", simHostKey: "k" } });
    const id = h.seed("idle");
    let sent = 0;
    let closedWith: number | undefined;
    const frames: string[] = [];
    // A bridge that answers the handshake and then never reads: everything the server sends stays in its memory.
    const session = new BridgeSession(h.app, { send: (t) => ((sent += t.length), frames.push(t.slice(0, 200))), close: (code) => void (closedWith ??= code) }, id);
    session.open();
    const hello = JSON.parse(frames[0]) as { nonce: string };
    const mine = "a".repeat(64);
    session.onMessage(JSON.stringify({ t: "auth", dorkId: id, nonce: mine, proof: await proof(await h.secret(id), "bridge", hello.nonce, mine) }));
    await until(() => session.authenticated, "authenticated");
    const png = Buffer.alloc(8 * 1024 * 1024 - 1024, 1);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png);
    session.onMessage(JSON.stringify({ t: "rpc", id: 1, op: "share_image", args: { data: png.toString("base64") } }));
    await until(() => frames.some((f) => f.includes('"id":1')), "shared");
    const imageId = /"id":"([0-9a-f]{32})"/.exec(frames.find((f) => f.includes('"id":1'))!)![1];
    for (let i = 2; i < 42 && closedWith === undefined; i++) {
      session.onMessage(JSON.stringify({ t: "rpc", id: i, op: "get_image", args: { id: imageId } }));
      await tick(1);
    }
    await until(() => closedWith !== undefined, "server hangs up", 10_000);
    expect(closedWith).toBe(1008);
    expect(sent).toBeLessThan(OUTBOUND_BYTES_PER_MINUTE + 16 * 1024 * 1024);
    session.close();
  }, 30_000);
});
