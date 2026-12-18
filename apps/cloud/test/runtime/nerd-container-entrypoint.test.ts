// Integration tests for apps/cloud/container/entrypoint.mjs: exercises the real HTTP control server, bridge launch +
// BRIDGE_SECRET_FILE handoff, graceful stop + tar.gz state archive (excluding credentials/caches), restore into a fresh
// container home, unmodified `agy acp` sign-in flow, and SIGTERM safety-net archive upload.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash, createHmac } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "vite-plus/test";

const ENTRYPOINT = decodeURIComponent(new URL("../../container/entrypoint.mjs", import.meta.url).pathname);
const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  while (cleanups.length) {
    const fn = cleanups.pop()!;
    await fn();
  }
});

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = http.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
    srv.once("error", reject);
  });
}

async function waitHealth(baseUrl: string, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/health`);
      if (res.ok) return (await res.json()) as Record<string, unknown>;
    } catch {
      // starting
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`entrypoint at ${baseUrl} did not become healthy`);
}

function makeTempEnv(prefix: string) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, "home");
  const state = join(root, "state");
  const work = join(home, "work");
  mkdirSync(work, { recursive: true });
  mkdirSync(state, { recursive: true });
  return { root, home, state, work };
}

function writeFakeBridge(dir: string) {
  const bin = join(dir, "fake-bridge.mjs");
  const marker = join(dir, "bridge-started.json");
  writeFileSync(
    bin,
    `#!/usr/bin/env node
import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
const secretFile = process.env.BRIDGE_SECRET_FILE;
const secret = secretFile ? readFileSync(secretFile, "utf8") : "";
if (secretFile) try { unlinkSync(secretFile); } catch {}
writeFileSync(${JSON.stringify(marker)}, JSON.stringify({
  dorkId: process.env.DORK_ID,
  hasSecretEnv: "BRIDGE_SECRET" in process.env,
  secretFromFile: secret,
  transport: process.env.DORKS_TRANSPORT,
  workerUrl: process.env.DORKS_WORKER_URL,
  stateDir: process.env.DORKS_STATE_DIR,
  workDir: process.env.DORKS_WORKDIR,
}));
process.on("SIGTERM", () => {
  writeFileSync(process.env.DORKS_STATE_DIR + "/clean-exit.txt", "flushed");
  process.exit(0);
});
setInterval(() => {}, 1000);
`,
    { mode: 0o755 },
  );
  chmodSync(bin, 0o755);
  return { bin, marker };
}

function writeFakeAgy(dir: string) {
  const bin = join(dir, "fake-agy.mjs");
  writeFileSync(
    bin,
    `#!/usr/bin/env node
import { execFile } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import readline from "node:readline";

if (process.argv[2] === "models") {
  process.stdout.write("gemini-4-neon-high\\tGemini 4 Neon (High)\\ngemini-4-hydrogen-medium\\tGemini 4 Hydrogen (Medium)\\n");
  process.exit(0);
}
if (process.argv[2] === "acp" && process.argv[3] === "--login") {
  const consent = "https://accounts.google.com/o/oauth2/auth?redirect_uri=" + encodeURIComponent("https://antigravity.google/oauth-callback") + "&state=XYZ";
  process.stdout.write("Open this link in a browser to log in with Google:\\n\\n  " + consent + "\\n\\nThen paste the authorization code:\\n");
  execFile(process.env.BROWSER || "open", [consent], () => {});
  const rl = readline.createInterface({ input: process.stdin });
  rl.once("line", (line) => {
    if (!line.trim()) process.exit(1);
    const tokenDir = join(process.env.HOME, ".gemini", "antigravity-cli");
    mkdirSync(tokenDir, { recursive: true, mode: 0o700 });
    writeFileSync(join(tokenDir, "antigravity-oauth-token"), JSON.stringify({ token: "ya29.container-test-token", pasted: line.trim() }), { mode: 0o600 });
    process.exit(0);
  });
}
`,
    { mode: 0o755 },
  );
  chmodSync(bin, 0o755);
  return bin;
}

async function startEntrypoint(opts: { port: number; env: Record<string, string> }) {
  const proc: ChildProcess = spawn(process.execPath, [ENTRYPOINT], {
    env: {
      PATH: process.env.PATH,
      CONTAINER_CONTROL_PORT: String(opts.port),
      AGENT_USER: "",
      ...opts.env,
    } as unknown as NodeJS.ProcessEnv,
    stdio: ["ignore", "pipe", "pipe"],
  });
  cleanups.push(async () => {
    if (proc.exitCode === null) {
      proc.kill("SIGKILL");
      await new Promise((r) => proc.once("exit", r));
    }
  });
  const baseUrl = `http://127.0.0.1:${opts.port}`;
  await waitHealth(baseUrl);
  return { proc, baseUrl };
}

test("start-bridge, stop archive (excluding secrets/caches), and restore into a fresh container", async () => {
  const a = makeTempEnv("dorks-ep-a-");
  const { bin: bridgeBin, marker } = writeFakeBridge(a.root);
  const portA = await freePort();
  const epA = await startEntrypoint({
    port: portA,
    env: {
      AGENT_HOME: a.home,
      DORKS_STATE_DIR: a.state,
      DORKS_WORKDIR: a.work,
      DORKS_BRIDGE_BIN: bridgeBin,
      DORKS_CONTAINER_MODE: "session",
    },
  });

  // Start bridge with env; verify BRIDGE_SECRET is handed via unlinked secret file, never child env.
  const startRes = await fetch(`${epA.baseUrl}/start-bridge`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      env: {
        DORK_ID: "dork-1234",
        BRIDGE_SECRET: "super-secret-value",
        DORKS_TRANSPORT: "s2",
        DORKS_WORKER_URL: "https://api.dorks.test",
      },
    }),
  });
  assert.equal(startRes.status, 200);
  const started = (await startRes.json()) as { ok: boolean; alreadyRunning: boolean; pid: number };
  assert.equal(started.ok, true);
  assert.equal(started.alreadyRunning, false);

  // Wait for fake bridge to write its startup marker.
  for (let i = 0; i < 40 && !existsSync(marker); i++) await new Promise((r) => setTimeout(r, 50));
  const info = JSON.parse(readFileSync(marker, "utf8"));
  assert.equal(info.dorkId, "dork-1234");
  assert.equal(info.hasSecretEnv, false);
  assert.equal(info.secretFromFile, "super-secret-value");

  // Second /start-bridge is idempotent.
  const again = (await (await fetch(`${epA.baseUrl}/start-bridge`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).json()) as {
    alreadyRunning: boolean;
    pid: number;
  };
  assert.equal(again.alreadyRunning, true);
  assert.equal(again.pid, started.pid);

  // Seed persistent files + secrets + caches + symlink.
  mkdirSync(join(a.home, ".gemini", "antigravity-cli", "conversations"), { recursive: true });
  mkdirSync(join(a.home, ".gemini", "antigravity-cli", "cache"), { recursive: true });
  mkdirSync(join(a.home, ".gemini", "config"), { recursive: true });
  mkdirSync(join(a.home, ".claude", "projects", "p1"), { recursive: true });
  mkdirSync(join(a.home, ".claude", "skills"), { recursive: true });
  mkdirSync(join(a.home, ".codex", "sessions"), { recursive: true });

  writeFileSync(join(a.state, "messages.log"), "cid1\n");
  writeFileSync(join(a.state, "claude-mcp.json"), '{"secret":"exclude-me"}');
  writeFileSync(join(a.home, ".gemini", "antigravity-cli", "conversations", "c1.pb"), "conv-data");
  writeFileSync(join(a.home, ".gemini", "antigravity-cli", "antigravity-oauth-token"), '{"token":"secret"}');
  writeFileSync(join(a.home, ".gemini", "antigravity-cli", "cache", "junk"), "cache-data");
  writeFileSync(join(a.home, ".gemini", "config", "mcp_config.json"), '{"mcpServers":{"x":"secret"}}');
  writeFileSync(join(a.home, ".claude", "projects", "p1", "sess.jsonl"), '{"type":"assistant"}\n');
  writeFileSync(join(a.home, ".claude", ".credentials.json"), '{"oauth":"secret"}');
  writeFileSync(join(a.home, ".codex", "sessions", "s1.json"), "{}");
  writeFileSync(join(a.home, ".codex", "auth.json"), '{"token":"secret"}');
  writeFileSync(join(a.work, "notes.md"), "coordinator notes");
  symlinkSync(join(a.home, ".claude", "skills"), join(a.home, ".gemini", "antigravity-cli", "skills"));

  // /stop gracefully stops bridge (clean-exit.txt written) and returns .tar.gz archive.
  const stopRes = await fetch(`${epA.baseUrl}/stop`, { method: "POST" });
  assert.equal(stopRes.status, 200);
  const archive = Buffer.from(await stopRes.arrayBuffer());
  assert.ok(archive.length > 0);

  // Restore into a completely fresh container home/state directory.
  const b = makeTempEnv("dorks-ep-b-");
  const portB = await freePort();
  const epB = await startEntrypoint({
    port: portB,
    env: {
      AGENT_HOME: b.home,
      DORKS_STATE_DIR: b.state,
      DORKS_WORKDIR: b.work,
      DORKS_BRIDGE_BIN: bridgeBin,
      DORKS_CONTAINER_MODE: "session",
    },
  });

  const restoreRes = await fetch(`${epB.baseUrl}/restore`, {
    method: "POST",
    headers: { "content-type": "application/gzip" },
    body: archive,
  });
  assert.equal(restoreRes.status, 200);

  // Persisted state + bridge flush marker + agent histories + work notes are all restored.
  assert.equal(readFileSync(join(b.state, "messages.log"), "utf8"), "cid1\n");
  assert.equal(readFileSync(join(b.state, "clean-exit.txt"), "utf8"), "flushed");
  assert.equal(readFileSync(join(b.home, ".gemini", "antigravity-cli", "conversations", "c1.pb"), "utf8"), "conv-data");
  assert.equal(readFileSync(join(b.home, ".claude", "projects", "p1", "sess.jsonl"), "utf8"), '{"type":"assistant"}\n');
  assert.equal(readFileSync(join(b.home, ".codex", "sessions", "s1.json"), "utf8"), "{}");
  assert.equal(readFileSync(join(b.work, "notes.md"), "utf8"), "coordinator notes");
  assert.equal(lstatSync(join(b.home, ".gemini", "antigravity-cli", "skills")).isSymbolicLink(), true);
  assert.equal(readlinkSync(join(b.home, ".gemini", "antigravity-cli", "skills")), join(a.home, ".claude", "skills"));

  // Credentials and caches were NOT included in the R2 archive.
  assert.equal(existsSync(join(b.state, "claude-mcp.json")), false);
  assert.equal(existsSync(join(b.home, ".gemini", "antigravity-cli", "antigravity-oauth-token")), false);
  assert.equal(existsSync(join(b.home, ".gemini", "antigravity-cli", "cache", "junk")), false);
  assert.equal(existsSync(join(b.home, ".gemini", "config", "mcp_config.json")), false);
  assert.equal(existsSync(join(b.home, ".claude", ".credentials.json")), false);
  assert.equal(existsSync(join(b.home, ".codex", "auth.json")), false);
});

test("agy sign-in endpoints run unmodified agy acp sign-in and capture token + models", async () => {
  const t = makeTempEnv("dorks-ep-agy-");
  const agyBin = writeFakeAgy(t.root);
  const port = await freePort();
  const ep = await startEntrypoint({
    port,
    env: {
      AGENT_HOME: t.home,
      DORKS_STATE_DIR: t.state,
      DORKS_WORKDIR: t.work,
      AGY_BIN: agyBin,
      DORKS_CONTAINER_MODE: "agy-sign-in",
    },
  });

  const startRes = await fetch(`${ep.baseUrl}/agy/sign-in/start`, { method: "POST" });
  assert.equal(startRes.status, 200);
  const { url } = (await startRes.json()) as { url: string };
  assert.match(url, /^https:\/\/accounts\.google\.com\/o\/oauth2\/auth\?/);

  const redirect = new URL(new URL(url).searchParams.get("redirect_uri")!);
  const callback = `${redirect.origin}${redirect.pathname}?code=4%2F0TEST&state=XYZ`;

  const finishRes = await fetch(`${ep.baseUrl}/agy/sign-in/finish`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ callback }),
  });
  assert.equal(finishRes.status, 200);
  const result = (await finishRes.json()) as { token: string; modelsOutput: string };
  assert.equal(JSON.parse(result.token).token, "ya29.container-test-token");
  assert.equal(JSON.parse(result.token).pasted, callback);
  assert.match(result.modelsOutput, /gemini-4-neon-high/);
});

test("SIGTERM safety-net uploads a signed state archive to /v1/bridge/:id/state-archive", async () => {
  const t = makeTempEnv("dorks-ep-sigterm-");
  const { bin: bridgeBin } = writeFakeBridge(t.root);
  const received: { path: string; auth: string; body: Buffer }[] = [];
  const mockWorkerPort = await freePort();
  const mockWorker = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    received.push({ path: req.url || "", auth: req.headers.authorization || "", body: Buffer.concat(chunks) });
    res.writeHead(200, { "content-type": "application/json" });
    res.end('{"ok":true}');
  });
  await new Promise<void>((r) => mockWorker.listen(mockWorkerPort, "127.0.0.1", () => r()));
  cleanups.push(() => new Promise<void>((r) => mockWorker.close(() => r())));

  const port = await freePort();
  const secret = "sigterm-bridge-secret";
  const dorkId = "dork-sigterm-1";
  const ep = await startEntrypoint({
    port,
    env: {
      AGENT_HOME: t.home,
      DORKS_STATE_DIR: t.state,
      DORKS_WORKDIR: t.work,
      DORKS_BRIDGE_BIN: bridgeBin,
      DORKS_CONTAINER_MODE: "session",
      DORK_ID: dorkId,
      BRIDGE_SECRET: secret,
      DORKS_WORKER_URL: `http://127.0.0.1:${mockWorkerPort}`,
    },
  });

  writeFileSync(join(t.work, "important.txt"), "save me on eviction");
  const exitP = new Promise<number | null>((r) => ep.proc.once("exit", (code) => r(code)));
  ep.proc.kill("SIGTERM");
  assert.equal(await exitP, 0);

  assert.equal(received.length, 1);
  assert.equal(received[0]!.path, `/v1/bridge/${dorkId}/state-archive`);
  const m = /^DorksBridge (\d+)\.([0-9a-f]{64})$/.exec(received[0]!.auth);
  assert.ok(m, "valid DorksBridge auth header");
  const digest = createHash("sha256").update(received[0]!.body).digest("hex");
  const want = createHmac("sha256", secret).update(`bridge|${m[1]}|PUT ${received[0]!.path} ${digest}`).digest("hex");
  assert.equal(m[2], want);
});
