import { Effect } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { BoxNotFoundError } from "../src/box";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { boatBox, BoatError, BRIDGE_START, CLAUDE_CODE_VERSION, CLAUDE_VERSION_CHECK, claudeCodeOutdated, desktopUrl, type BoatCall, type BoatOptions } from "../src/boat";

const KEY = "boat_secret_test";
const NAME = "dork-123";
const CREATE = {
  name: NAME,
  initCommand: "dorks-bridge",
  generation: 1,
  env: { DORK_ID: NAME, BRIDGE_URL: "wss://dorks.example/bridge", BRIDGE_SECRET: "secret-bridge" },
};

function fake() {
  const boxes = new Map<string, { id: string; state: string; labels: Record<string, string>; dataExpiredAt?: string }>();
  const requests: { method: string; path: string; body?: any; headers: Record<string, string> }[] = [];
  const keys = new Map<string, string>();
  let next = 0;
  let boxBridgeSha = "a".repeat(64);
  let boxClaude = "2.1.355";
  let fail: ((method: string, path: string) => Response | undefined) | undefined;
  const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
  type Req = { method: string; url: URL; body?: any; headers: Record<string, string> };
  const collection = ({ method, url, body, headers }: Req) => {
    if (method === "GET") {
      const label = url.searchParams.get("label");
      const matches = [...boxes.values()].filter((b) => !label || Object.entries(b.labels).some(([k, v]) => `${k}=${v}` === label));
      return json({ ok: true, sandboxes: matches, pageInfo: { nextCursor: null } });
    }
    const key = headers["Idempotency-Key"];
    const id = keys.get(key) ?? `bx_2345678${"abcdefghjkmnpqrstuvwxyz"[next++]}`;
    keys.set(key, id);
    if (!boxes.has(id)) boxes.set(id, { id, state: "provisioning", labels: body.labels });
    return json({ ok: true, sandbox: boxes.get(id) }, 202);
  };
  const get = (box: { state: string }) => {
    if (box.state === "provisioning" || box.state === "resuming") box.state = "idle";
    if (box.state === "archiving") box.state = "archived";
    return json({ ok: true, sandbox: box });
  };
  const actions: Record<string, (box: { id: string; state: string }, body: any) => Response> = {
    "GET ": get,
    "POST /commands": (_box, body) =>
      json(
        body.detached
          ? { ok: true, processId: "p1" }
          : {
              ok: true,
              exitCode: 0,
              stdout: `${body.command.includes('sha256sum "$(') ? `${boxBridgeSha}  /usr/local/bin/dorks-bridge\n` : ""}${body.command.includes("claude --version") ? `${boxClaude} (Claude Code)\n` : ""}`,
            },
      ),
    "PUT /files": () => json({ ok: true }),
    "POST /stop": (box) => json({ ok: true, status: "archiving", sandbox: Object.assign(box, { state: "archiving" }) }, 202),
    "POST /resume": (box) => json({ ok: true, sandbox: Object.assign(box, { state: box.state === "archiving" ? "idle" : "resuming" }) }, 202),
    "POST /host": (box, body) => json({ url: `https://dk${box.id.slice(3)}-${body.port}.on.boat.dev${body.public ? "" : "?_token=tok_secret"}`, access: body.public ? "public" : "protected" }),
    "DELETE ": (box) => (boxes.delete(box.id), json({ ok: true }, 202)),
  };
  const notFound = () => json({ ok: false, code: "not_found" }, 404);
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const path = `${url.pathname}${url.search}`;
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const headers = init?.headers as Record<string, string>;
    requests.push({ method, path, body, headers });
    const forced = fail?.(method, path);
    if (forced) return forced;
    if (url.pathname === "/api/v1/sandboxes") return collection({ method, url, body, headers });
    const match = /^\/api\/v1\/sandboxes\/([^/]+)(\/.*)?$/.exec(url.pathname);
    const box = match && boxes.get(match[1]);
    const action = box && actions[`${method} ${match[2] ?? ""}`];
    return action ? action(box, body) : notFound();
  }) as typeof fetch;
  const provider = (bridge?: BoatOptions["bridge"]) => boatBox({ apiKey: KEY, scope: "wss://dorks.example/bridge", fetch: fetcher, sleep: async () => {}, bridge });
  return {
    boxes,
    requests,
    provider: provider(),
    withBridge: provider,
    fetcher,
    setBoxBridge: (sha: string) => {
      boxBridgeSha = sha;
    },
    setBoxClaude: (version: string) => {
      boxClaude = version;
    },
    setFail: (value: typeof fail) => {
      fail = value;
    },
  };
}

describe("Boat sandbox provider", () => {
  it("installs this server's bridge over a box's older one before starting it, and leaves a current one alone", async () => {
    const f = fake();
    const bridge = { base64: Buffer.from("new bridge").toString("base64"), sha256: "b".repeat(64) };
    const provider = f.withBridge(async () => bridge);
    const { id } = await provider.createFromSnapshot("dorks-base", CREATE);
    const after = (i: number) => f.requests.slice(i).filter((r) => r.path.includes(id) && r.method !== "GET");
    const steps = after(0).map((r) => (r.path.endsWith("/files") ? "upload" : r.body?.detached ? "start" : r.body?.command?.includes("sudo install") ? "install" : "other"));
    expect(steps.slice(-3)).toEqual(["upload", "install", "start"]);
    expect(f.requests.find((r) => r.path.endsWith("/files"))?.body).toMatchObject({ content: bridge.base64, encoding: "base64" });

    f.setBoxBridge(bridge.sha256);
    const mark = f.requests.length;
    f.boxes.get(id)!.state = "archived";
    await provider.resume(id);
    expect(after(mark).some((r) => r.path.endsWith("/files"))).toBe(false);
    expect(after(mark).some((r) => r.body?.detached)).toBe(true);
  });
  it("upgrades a box's older Claude Code before starting the bridge, so an older worker runs the current models", async () => {
    const f = fake();
    const bridge = { base64: Buffer.from("new bridge").toString("base64"), sha256: "a".repeat(64) };
    const provider = f.withBridge(async () => bridge);
    f.setBoxClaude("2.1.330");
    const { id } = await provider.createFromSnapshot("dorks-base", CREATE);
    const after = (i: number) => f.requests.slice(i).filter((r) => r.path.endsWith("/commands"));
    const steps = after(0).map((r) => (r.body?.detached ? "start" : r.body?.command?.includes("npm install") ? "upgrade" : "check"));
    expect(steps.slice(-2)).toEqual(["upgrade", "start"]);
    expect(after(0).find((r) => r.body?.command?.includes("npm install"))?.body.command).toContain(`@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}`);

    f.setBoxClaude(CLAUDE_CODE_VERSION);
    const mark = f.requests.length;
    f.boxes.get(id)!.state = "archived";
    await provider.resume(id);
    expect(after(mark).some((r) => r.body?.command?.includes("npm install"))).toBe(false);
    expect(after(mark).some((r) => r.body?.detached)).toBe(true);
  });

  it("still starts the bridge when the Claude Code upgrade fails", async () => {
    const f = fake();
    f.setBoxClaude("2.1.330");
    f.setFail((method, path) =>
      method === "POST" && path.endsWith("/commands") && f.requests.at(-1)?.body?.command?.includes("npm install")
        ? new Response(JSON.stringify({ ok: false, code: "bad_request" }), { status: 400 })
        : undefined,
    );
    await f.provider.createFromSnapshot("dorks-base", CREATE);
    expect(f.requests.some((r) => r.body?.command?.includes("npm install"))).toBe(true);
    expect(f.requests.some((r) => r.body?.detached)).toBe(true);
  });

  it("reads which Claude Code versions are older than the pin, and pins what the Boat image installs", () => {
    expect(claudeCodeOutdated("a  /usr/local/bin/dorks-bridge\n2.1.330 (Claude Code)\n", "2.1.355")).toBe(true);
    expect(claudeCodeOutdated("2.1.355 (Claude Code)", "2.1.355")).toBe(false);
    expect(claudeCodeOutdated("2.2.1 (Claude Code)", "2.1.355")).toBe(false);
    expect(claudeCodeOutdated("1.9.999 (Claude Code)", "2.1.355")).toBe(true);
    expect(claudeCodeOutdated("", "2.1.355")).toBe(false);
    const install = readFileSync(new URL("../../../infra/snapshot/boat-install.sh", import.meta.url), "utf8");
    expect(install).toContain(`@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}`);
  });

  it("reads Claude Code's version without running the CLI, and asks a CLI that npm did not install", () => {
    const root = mkdtempSync(join(tmpdir(), "claude-check-"));
    const pkg = join(root, "claude-code");
    mkdirSync(join(pkg, "bin"), { recursive: true });
    const cli = join(pkg, "bin", "claude.exe");
    writeFileSync(cli, "#!/bin/sh\necho '1.0.0 (Claude Code)'\n", { mode: 0o755 });
    symlinkSync(cli, join(root, "claude"));
    const check = () => execFileSync("bash", ["-c", CLAUDE_VERSION_CHECK], { encoding: "utf8", env: { PATH: `${root}:/usr/bin:/bin` } });
    expect(check()).toBe("1.0.0 (Claude Code)\n");
    writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "@anthropic-ai/claude-code", version: "2.1.355" }, null, 2));
    expect(check()).toBe("2.1.355 (Claude Code)\n");
    rmSync(join(root, "claude"));
    expect(check()).toBe("");
  });

  it("creates from a saved snapshot with a 30-minute auto-stop and without account secrets, and starts the bridge without putting secrets in commands", async () => {
    const f = fake();
    const { id } = await f.provider.createFromSnapshot("dorks-base", CREATE);
    const post = f.requests.find((r) => r.method === "POST" && r.path === "/api/v1/sandboxes")!;
    expect(post.body).toEqual({
      from: "dorks-base",
      name: NAME,
      labels: { dorks: expect.stringMatching(/^[a-f0-9]{64}$/), "dorks-generation": post.headers["Idempotency-Key"] },
      env: CREATE.env,
      noEnv: true,
      ttlSeconds: 1800,
    });
    expect(post.headers.Authorization).toBe(`Bearer ${KEY}`);
    expect(post.headers["Idempotency-Key"]).toBeTruthy();
    expect(f.requests.find((r) => r.method === "POST" && r.path.endsWith("/commands") && r.body.detached)?.body.command).toBe(BRIDGE_START);
    expect(
      f.requests
        .filter((r) => r.path.endsWith("/commands"))
        .map((r) => r.body.command)
        .join(" "),
    ).not.toContain(CREATE.env.BRIDGE_SECRET);
    expect(f.boxes.has(id)).toBe(true);
  });

  it("sends every request to the pinned organization wallet", async () => {
    const f = fake();
    const provider = boatBox({ apiKey: KEY, scope: "wss://dorks.example/bridge", org: "my team", fetch: f.fetcher, sleep: async () => {} });
    const { id } = await provider.createFromSnapshot("dorks-base", CREATE);
    await provider.pause(id);
    expect(f.requests.every((r) => r.headers["X-Boat-Org"] === "my team")).toBe(true);
  });

  it("adopts a box after a lost create response rather than billing another one", async () => {
    const f = fake();
    const first = await f.provider.createFromSnapshot("dorks-base", CREATE);
    const second = await f.provider.createFromSnapshot("dorks-base", CREATE);
    expect(second).toEqual(first);
    expect(f.requests.filter((r) => r.method === "POST" && r.path === "/api/v1/sandboxes")).toHaveLength(1);
  });

  it("retries an in-progress create with the same key and body", async () => {
    const f = fake();
    let first = true;
    f.setFail((method, path) => {
      if (method === "POST" && path === "/api/v1/sandboxes" && first) {
        first = false;
        return new Response(JSON.stringify({ code: "idempotency_in_progress" }), { status: 409 });
      }
    });
    await f.provider.createFromSnapshot("dorks-base", CREATE);
    const attempts = f.requests.filter((r) => r.method === "POST" && r.path === "/api/v1/sandboxes");
    expect(attempts).toHaveLength(2);
    expect(attempts[0].headers["Idempotency-Key"]).toBe(attempts[1].headers["Idempotency-Key"]);
    expect(attempts[0].body).toEqual(attempts[1].body);
  });

  it("rides out a dropped connection on reads instead of failing the create", async () => {
    const f = fake();
    let drops = 2;
    f.setFail((method, path) => {
      if (method === "GET" && path.startsWith("/api/v1/sandboxes?") && drops-- > 0) throw new TypeError("fetch failed");
    });
    await f.provider.createFromSnapshot("dorks-base", CREATE);
    expect(f.requests.filter((r) => r.method === "GET" && r.path.startsWith("/api/v1/sandboxes?"))).toHaveLength(3);
  });

  it("keeps boxes from another Dorks installation separate", async () => {
    const f = fake();
    const first = await f.provider.createFromSnapshot("dorks-base", CREATE);
    const other = boatBox({
      apiKey: KEY,
      scope: "instance-b",
      fetch: f.fetcher,
      sleep: async () => {},
    });
    const second = await other.createFromSnapshot("dorks-base", CREATE);
    expect(second.id).not.toBe(first.id);
    expect(f.boxes.get(second.id)?.labels.dorks).not.toBe(f.boxes.get(first.id)?.labels.dorks);
    expect(f.boxes.has(first.id)).toBe(true);
  });

  it("stops, resumes, and restarts the guarded bridge, even when resumed twice", async () => {
    const f = fake();
    const { id } = await f.provider.createFromSnapshot("dorks-base", CREATE);
    await f.provider.pause(id);
    expect(f.boxes.get(id)?.state).toBe("archived");
    await f.provider.pause(id);
    expect(f.requests.filter((r) => r.path.endsWith("/stop"))).toHaveLength(1);
    f.boxes.get(id)!.state = "stopped";
    await f.provider.pause(id);
    await expect(f.provider.resume(id, { onlyIfRunning: true })).rejects.toThrow("sandbox is offline");
    await f.provider.resume(id);
    expect(f.requests.find((r) => r.path.endsWith("/resume"))?.body).toEqual({ ttlSeconds: 1800 });
    await f.provider.resume(id);
    expect(f.requests.filter((r) => r.path.endsWith("/resume"))).toHaveLength(1);
    expect(f.requests.filter((r) => r.path.endsWith("/commands") && r.body.detached)).toHaveLength(3);
  });

  it("uses a new creation key after the prior box is deleted", async () => {
    const f = fake();
    const first = await f.provider.createFromSnapshot("dorks-base", CREATE);
    await f.provider.delete(first.id);
    const second = await f.provider.createFromSnapshot("dorks-base", { ...CREATE, generation: 2 });
    expect(second.id).not.toBe(first.id);
    expect(f.requests.find((r) => r.method === "DELETE")?.headers["X-Ascii-Confirm-Delete"]).toBe(first.id);
    await expect(f.provider.delete(first.id)).resolves.toBeUndefined();
  });

  it("does not adopt or delete a different generation's sandbox", async () => {
    const f = fake();
    const first = await f.provider.createFromSnapshot("dorks-base", CREATE);
    f.boxes.get(first.id)!.state = "idle";
    const second = await f.provider.createFromSnapshot("dorks-base", { ...CREATE, generation: 2 });
    expect(second.id).not.toBe(first.id);
    expect(f.boxes.has(first.id)).toBe(true);
  });

  it("records the box before bridge startup and reuses it when startup fails", async () => {
    const f = fake();
    let recorded: string | undefined;
    f.setFail((method, path) => {
      if (method !== "POST" || !path.endsWith("/commands")) return;
      expect(recorded).toBeDefined();
      return new Response(JSON.stringify({ ok: true, exitCode: 127 }));
    });
    const onAllocated = async (id: string) => {
      recorded = id;
      return true;
    };
    await expect(f.provider.createFromSnapshot("dorks-base", { ...CREATE, onAllocated })).rejects.toThrow(/missing flock or dorks-bridge/);
    const id = recorded;
    expect(f.boxes.has(id!)).toBe(true);
    f.setFail(undefined);
    await expect(f.provider.createFromSnapshot("dorks-base", { ...CREATE, onAllocated })).resolves.toEqual({ id });
    expect(f.boxes.size).toBe(1);
  });

  it("leaves an in-flight stop available for a superseding wake", async () => {
    const f = fake();
    const { id } = await f.provider.createFromSnapshot("dorks-base", CREATE);
    await f.provider.pause(id, async () => false);
    expect(f.boxes.get(id)?.state).toBe("archiving");
  });

  it("requests a warm resume before waiting for a stop and honors Retry-After", async () => {
    const f = fake();
    const delays: number[] = [];
    const provider = boatBox({
      apiKey: KEY,
      scope: "warm test",
      fetch: f.fetcher,
      sleep: async (ms) => {
        delays.push(ms);
      },
    });
    const { id } = await provider.createFromSnapshot("dorks-base", CREATE);
    let attempts = 0;
    f.setFail((method, path) => {
      if (method === "GET" && path.endsWith(id)) return Response.json({ sandbox: { id, state: "archiving" } });
      if (path.endsWith("/resume") && attempts++ === 0) return Response.json({ code: "sandbox_stopping" }, { status: 409, headers: { "Retry-After": "5" } });
    });
    await provider.resume(id);
    expect(attempts).toBe(2);
    expect(delays).toEqual([5000]);
  });

  it("treats expired snapshot data as a missing box but preserves other conflicts", async () => {
    const f = fake();
    const { id } = await f.provider.createFromSnapshot("dorks-base", CREATE);
    f.boxes.get(id)!.state = "archived";
    f.setFail((method, path) => (method === "POST" && path.endsWith("/resume") ? new Response(JSON.stringify({ code: "snapshot_data_expired" }), { status: 409 }) : undefined));
    await expect(f.provider.resume(id)).rejects.toBeInstanceOf(BoxNotFoundError);
    f.setFail((method, path) => (method === "POST" && path.endsWith("/resume") ? new Response(JSON.stringify({ code: "type_too_small" }), { status: 409 }) : undefined));
    await expect(f.provider.resume(id)).rejects.toBeInstanceOf(BoatError);
  });

  it("reports a deleted sandbox as missing and leaves stopping an already-deleted sandbox idempotent", async () => {
    const f = fake();
    await expect(f.provider.resume("bx_23456789")).rejects.toBeInstanceOf(BoxNotFoundError);
    await expect(f.provider.pause("bx_23456789")).resolves.toBeUndefined();
    await expect(f.provider.delete("bx_23456789")).resolves.toBeUndefined();
  });

  it("does not turn auth failures or a 500 into a missing box", async () => {
    const f = fake();
    f.setFail(() => new Response(JSON.stringify({ code: "unauthorized", message: KEY }), { status: 401 }));
    const error = await f.provider.resume("bx_23456789").then(
      () => {
        throw new Error("expected auth failure");
      },
      (e: BoatError) => e,
    );
    expect(error.message).not.toContain(KEY);
    f.setFail(() => new Response(JSON.stringify({ code: "not_found", message: CREATE.env.BRIDGE_SECRET }), { status: 500 }));
    await expect(f.provider.resume("bx_23456789")).rejects.toBeInstanceOf(BoatError);
  });

  it("rejects path traversal ids and an unscoped deployment", async () => {
    const f = fake();
    await expect(f.provider.delete("../sandboxes")).rejects.toThrow(/invalid sandbox id/);
    expect(f.requests).toHaveLength(0);
    expect(() => boatBox({ apiKey: KEY, scope: "" })).toThrow(/scope/);
  });

  it("hosts a port publicly, so the Browser tab's iframe needs no third-party cookie, and never keeps a token", async () => {
    const f = fake();
    const { id } = await f.provider.createFromSnapshot("snap", CREATE);
    expect(await f.provider.hostPort!(id, 3000, { title: "Web app" })).toEqual({ url: `https://dk${id.slice(3)}-3000.on.boat.dev/` });
    expect(f.requests.at(-1)).toMatchObject({ method: "POST", path: `/api/v1/sandboxes/${id}/host`, body: { port: 3000, public: true, title: "Web app" } });
    expect(f.requests.at(-1)!.body).not.toHaveProperty("localhost");
    f.setFail((method, path) => (path.endsWith("/host") ? new Response(JSON.stringify({ url: "https://x-3000.on.boat.dev?_token=tok_secret" })) : undefined));
    expect((await f.provider.hostPort!(id, 3000, { localhost: true })).url).not.toContain("tok_secret");
  });
});

describe("desktop stream URL", () => {
  const noSleep = () => Effect.void;
  const run = (e: Parameters<typeof Effect.runPromise>[0]) => Effect.runPromise(e);
  it("waits out provisioning and hides the viewer chrome without touching the token fragment", async () => {
    const answers = [
      { ok: true, provisioning: true },
      { ok: true, desktopUrl: "https://box-desktop.on.boat.dev/stream.html?theme=light#token=t0k" },
    ];
    const paths: string[] = [];
    const call: BoatCall = (_op, _method, path) => Effect.sync(() => (paths.push(path), answers.shift()));
    const url = await run(desktopUrl(call, "/sandboxes/bx_23456789/desktop", { theme: "light" }, noSleep));
    expect(url).toBe("https://box-desktop.on.boat.dev/stream.html?theme=light&overlay=0#token=t0k");
    expect(paths).toEqual(["/sandboxes/bx_23456789/desktop?theme=light", "/sandboxes/bx_23456789/desktop?theme=light"]);
  });
  it("gives up on a stream that never starts with a retryable code", async () => {
    const call: BoatCall = () => Effect.succeed({ ok: true, provisioning: true });
    await expect(run(desktopUrl(call, "/sandboxes/bx_23456789/desktop", { theme: "dark" }, noSleep, 0))).rejects.toMatchObject({ code: "provisioning" });
  });
  it("refuses a non-https URL", async () => {
    const bad: BoatCall = () => Effect.succeed({ ok: true, desktopUrl: "javascript:alert(1)" });
    await expect(run(desktopUrl(bad, "/sandboxes/bx_23456789/desktop", { theme: "dark" }, noSleep))).rejects.toBeInstanceOf(BoatError);
  });
});
