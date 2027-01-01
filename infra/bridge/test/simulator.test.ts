import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { McpServer } from "../src/mcp";
import type { Lease } from "../src/simulator";
import { previewMethods } from "../src/previews";
import { closeBridges, fakeBridge, FakeTransport } from "./helpers";

afterEach(closeBridges);

const listed = async (s: McpServer) => ((await s.handle(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }))) as any).result.tools.map((t: { name: string }) => t.name) as string[];
const call = (s: McpServer, name: string, args: unknown) => s.handle(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })) as Promise<any>;

describe("run_wait", () => {
  it("names the run to the Worker and tells the agent to stop, or that the run has ended", async () => {
    const sent: any[] = [];
    let reply: unknown = { waiting: true };
    const b = await fakeBridge({ "crew.role": () => ({ role: null, provider: "claude", runtime: "linux" }), "run.wait": (p: any) => (sent.push(p), reply) });
    const s = new McpServer(b.env);
    const run = "https://github.com/acme/app/actions/runs/123/job/4";
    expect((await call(s, "run_wait", { run, next: "Install it" })).result.content[0].text).toContain("End your turn now");
    expect(sent).toEqual([{ repo: "acme/app", runId: 123, note: "Install it" }]);
    reply = { waiting: false, conclusion: "failure" };
    expect((await call(s, "run_wait", { run })).result.content[0].text).toContain("already ended: failure");
    expect((await call(s, "run_wait", { run: "123" })).result.isError).toBe(true);
  });

  it("marks the turn as waiting only when the Worker keeps the wait", async () => {
    const t = new FakeTransport();
    let waiting = 0;
    const methods = previewMethods(t, () => {}, undefined, undefined, { waiting: () => waiting++ });
    await methods["run.wait"]!({ repo: "acme/app", runId: 1 });
    t.runWait = async () => ({ waiting: false }) as never;
    await methods["run.wait"]!({ repo: "acme/app", runId: 1 });
    expect(waiting).toBe(1);
  });
});

describe("wait_for, wait_list and wait_cancel", () => {
  it("registers durable waits, lists them, cancels them, and marks the turn waiting only when waiting", async () => {
    const sent: any[] = [];
    const b = await fakeBridge({
      "crew.role": () => ({ role: null, provider: "claude", runtime: "linux" }),
      "wait.op": (p: any) => {
        sent.push(p);
        if (p.action === "list") return { waits: [{ id: "w_1", kind: "timer", label: "deploy check", note: "verify URL", dueAt: 1_700_000_060_000 }] };
        if (p.action === "cancel") return { cancelled: 1 };
        if (p.kind === "simulator_build" && p.buildId === "xcb_done") return { waiting: false, status: "succeeded", assetId: "ast_1", zone: "us-west" };
        return { waiting: true, id: "w_1", kind: p.kind, label: p.label ?? "wake timer", dueAt: 1_700_000_060_000 };
      },
    });
    const s = new McpServer(b.env);
    const created = await call(s, "wait_for", { kind: "timer", seconds: 60, label: "deploy check", next: "verify URL" });
    expect(created.result.content[0].text).toContain("End your turn now");
    expect(sent[0]).toEqual({ action: "create", kind: "timer", seconds: 60, label: "deploy check", note: "verify URL" });

    const doneBuild = await call(s, "wait_for", { kind: "simulator_build", buildId: "xcb_done" });
    expect(doneBuild.result.content[0].text).toContain("already ended: succeeded");
    expect(doneBuild.result.content[0].text).toContain("ast_1");

    const listed = await call(s, "wait_list", {});
    expect(listed.result.content[0].text).toContain("[w_1] timer: deploy check");

    const cancelled = await call(s, "wait_cancel", { id: "w_1" });
    expect(cancelled.result.content[0].text).toContain("Cancelled 1 durable wait");

    const t = new FakeTransport();
    let waiting = 0;
    const methods = previewMethods(t, () => {}, undefined, undefined, { waiting: () => waiting++ });
    await methods["wait.op"]!({ action: "create", kind: "timer", seconds: 60 });
    await methods["wait.op"]!({ action: "list" });
    expect(waiting).toBe(1);
  });
});

describe("simulator tools", () => {
  it("are listed on a Linux worker only: not on a Mac (Xcode's own simulators) nor locally", async () => {
    for (const [runtime, has] of [
      ["linux", true],
      ["mac", false],
      ["local", false],
    ] as const) {
      const b = await fakeBridge({ "crew.role": () => ({ role: null, provider: "claude", runtime }) });
      const names = await listed(new McpServer(b.env));
      expect(names.includes("simulator_build"), runtime).toBe(has);
      expect(names.includes("simulator_lease"), runtime).toBe(has);
      expect(names.includes("simulator_use"), runtime).toBe(has);
    }
  });

  it("leases through the bridge, then asks the Worker for every look and tap, and releases it", async () => {
    const lease: Lease = { instanceId: "ios_1", model: "iphone", streamUrl: "https://run.cloud/viewer#x", expiresAt: Date.now() + 3_600_000 };
    const sent: any[] = [];
    const b = await fakeBridge({
      "crew.role": () => ({ role: null, provider: "claude", runtime: "linux" }),
      simulator: (p: any) => (
        sent.push(p),
        p.action === "release"
          ? { released: true }
          : p.action === "screenshot"
            ? { png: "iVBORw0KGgo=", accessibility: { screen: { width: 390 }, children: [{ label: "Sign in" }] } }
            : p.action === "use"
              ? { done: p.actions.map((a: any) => ({ action: a.action, ok: true })) }
              : { lease, reused: false }
      ),
    });
    const s = new McpServer(b.env);
    const leased = await call(s, "simulator_lease", {});
    expect(leased.result.content[0].text).toContain("Leased an iPhone simulator (ios_1)");
    expect(leased.result.content[0].text).toContain("https://run.cloud/viewer#x");
    const shot = await call(s, "simulator_screenshot", {});
    expect(shot.result.isError).toBe(false);
    expect(shot.result.content[0]).toEqual({ type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" });
    expect(shot.result.content[1].text).toContain("Sign in");
    const used = await call(s, "simulator_use", {
      actions: [
        { action: "tap", x: 0.5, y: 0.8 },
        { action: "typeText", text: "hi" },
      ],
    });
    expect(used.result.content[0].text).toBe("Ran 2 actions: tap, typeText.");
    expect((await call(s, "simulator_release", {})).result.content[0].text).toBe("Released the simulator.");
    expect(sent.map((p) => p.action)).toEqual(["lease", "screenshot", "use", "release"]);
  });

  it("hashes a build, uploads it to the signed URL the Worker reserved, then finalizes and installs it", async () => {
    const lease: Lease = { instanceId: "ios_1", model: "iphone", streamUrl: null, expiresAt: Date.now() + 3_600_000 };
    const dir = mkdtempSync(join(tmpdir(), "sim-test-"));
    const file = join(dir, "App.tar.gz");
    writeFileSync(file, "abc");
    const puts: { url: string; headers: Record<string, string>; len: number }[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (url: any, init?: any) =>
      url === "https://up.test/a1" ? (puts.push({ url, headers: init.headers, len: init.body.length }), new Response(null, { status: 200 })) : realFetch(url, init)) as typeof fetch;
    const sent: any[] = [];
    try {
      const b = await fakeBridge({
        "crew.role": () => ({ role: null, provider: "claude", runtime: "linux" }),
        simulator: (p: any) => (
          sent.push(p),
          p.action === "upload"
            ? { assetId: "a1", reused: false, upload: { url: "https://up.test/a1", headers: { "x-amz": "1" }, finalizeUrl: null } }
            : p.action === "lease"
              ? { lease, reused: false }
              : {}
        ),
      });
      const s = new McpServer(b.env);
      await call(s, "simulator_lease", {});
      const r = await call(s, "simulator_install", { path: file });
      expect(r.result.isError).toBe(false);
      await call(s, "simulator_release", {});
    } finally {
      globalThis.fetch = realFetch;
    }
    expect(sent.map((p) => p.action)).toEqual(["lease", "upload", "finalize", "install", "release"]);
    expect(sent[1]).toMatchObject({ byteSize: 3, md5: "900150983cd24fb0d6963f7d28e17f72", name: "App.tar.gz" });
    expect(puts).toEqual([{ url: "https://up.test/a1", headers: { "content-type": "application/octet-stream", "x-amz": "1" }, len: 3 }]);
    expect(sent[3]).toMatchObject({ assetId: "a1" });
  });

  it("passes every action the tools use through the real bridge to the Worker", async () => {
    const t = new FakeTransport();
    const simulator = previewMethods(t, () => {}).simulator!;
    const actions = ["status", "lease", "upload", "finalize", "install", "screenshot", "use", "logs", "release", "build_prepare", "build_start", "build_get", "build_list"];
    for (const action of actions) await simulator({ action });
    expect(t.simulatorCalls.map((c) => c.action)).toEqual(actions);
    await expect(simulator({ action: "erase" })).rejects.toThrow("action must be one of");
  });

  it("builds on Run Cloud, installs directly by assetId, auto-rebundles, and falls back to full build if rebundle fails", async () => {
    const root = mkdtempSync(join(tmpdir(), "sim-proj-"));
    const cacheDir = mkdtempSync(join(tmpdir(), "sim-cache-"));
    const prevCache = process.env.XDG_CACHE_HOME;
    process.env.XDG_CACHE_HOME = cacheDir;
    const mobileDir = join(root, "apps", "mobile");
    const { mkdirSync } = await import("node:fs");
    mkdirSync(mobileDir, { recursive: true });
    writeFileSync(join(mobileDir, "package.json"), JSON.stringify({ name: "@demo/mobile", dependencies: { expo: "58.0.0" } }));
    writeFileSync(join(mobileDir, "app.json"), JSON.stringify({ expo: { name: "Demo" } }));
    const lease: Lease = { instanceId: "ios_1", model: "iphone", streamUrl: null, expiresAt: Date.now() + 3_600_000 };
    const sent: any[] = [];
    const puts: number[] = [];
    let buildSeq = 0;
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (url: any, init?: any) => {
      if (String(url).startsWith("https://up.test/src")) {
        puts.push(init.body.length);
        // Second upload gets 412 (already uploaded immutable source) — treated as success.
        return new Response(null, { status: puts.length === 2 ? 412 : 200 });
      }
      return realFetch(url, init);
    }) as typeof fetch;
    try {
      const b = await fakeBridge({
        "crew.role": () => ({ role: null, provider: "claude", runtime: "linux" }),
        simulator: (p: any) => {
          sent.push(p);
          if (p.action === "build_list") return { items: [] };
          if (p.action === "build_prepare")
            return { idempotencyKey: `idem_${++buildSeq}`, request: p.request, sourceUpload: p.sourceUpload, upload: { url: `https://up.test/src/${buildSeq}`, headers: {} } };
          if (p.action === "build_start") {
            const isRebundle = !!p.request?.reuse?.basisBuildId;
            return { build: { id: `xcb_${buildSeq}`, status: "running", reuse: { mode: isRebundle ? "rebundle" : "full", basisBuildId: p.request?.reuse?.basisBuildId ?? null } } };
          }
          if (p.action === "build_get") {
            // Make build #2 (auto-rebundle) fail so we verify automatic fallback to build #3 (full).
            if (p.buildId === "xcb_2") return { build: { id: "xcb_2", status: "failed", reuse: { mode: "rebundle" }, failure: { reason: "native fingerprint changed" } }, logTail: "native mismatch" };
            return {
              build: { id: p.buildId, status: "staged", zone: "us-east-1", reuse: { mode: "full" }, artifact: { kind: "simulator-app", installable: true, assetId: `ast_${p.buildId}` } },
              logTail: null,
            };
          }
          if (p.action === "lease") return { lease, reused: sent.filter((x) => x.action === "lease").length > 1 };
          return {};
        },
      });
      const s = new McpServer(b.env);
      const first = await call(s, "simulator_build", { path: root, waitSeconds: 5 });
      expect(first.result.isError).toBe(false);
      expect(first.result.content[0].text).toContain("assetId: ast_xcb_1");
      expect(first.result.content[0].text).toContain("zone: us-east-1");
      // Lease with assetId + zone pre-installs on boot.
      const leased = await call(s, "simulator_lease", { assetId: "ast_xcb_1", zone: "us-east-1" });
      expect(leased.result.content[0].text).toContain("Installed asset ast_xcb_1");
      // Direct install by assetId skips upload.
      const inst = await call(s, "simulator_install", { assetId: "ast_xcb_1" });
      expect(inst.result.isError).toBe(false);
      expect(inst.result.content[0].text).toContain("Installed asset ast_xcb_1");
      // Second build auto-tries rebundle against xcb_1, sees failure, and falls back to full build xcb_3!
      const second = await call(s, "simulator_build", { path: root, waitSeconds: 5 });
      expect(second.result.isError).toBe(false);
      expect(second.result.content[0].text).toContain("xcb_3");
      expect(second.result.content[0].text).toContain("assetId: ast_xcb_3");
      const starts = sent.filter((x) => x.action === "build_start");
      expect(starts.map((x) => x.request?.reuse?.basisBuildId ?? null)).toEqual([null, "xcb_1", null]);
      expect(starts[0].request.reactNative).toEqual({ expoAppDir: "apps/mobile" });
      await call(s, "simulator_release", {});
    } finally {
      globalThis.fetch = realFetch;
      if (prevCache === undefined) delete process.env.XDG_CACHE_HOME;
      else process.env.XDG_CACHE_HOME = prevCache;
    }
  });

  it("says to lease first when none is held", async () => {
    const b = await fakeBridge({ "crew.role": () => ({ role: null, provider: "claude", runtime: "linux" }), simulator: () => ({ lease: null }) });
    const r = await call(new McpServer(b.env), "simulator_screenshot", {});
    expect(r.result.isError).toBe(true);
    expect(r.result.content[0].text).toContain("simulator_lease");
  });
});
