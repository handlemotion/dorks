#!/usr/bin/env node
// Container PID 1 for coordinator dorks (`mode: "nerd"`) and Antigravity Google sign-in on Cloudflare Containers.
// Exposes an internal HTTP control server (reachable only by the owning NerdContainer Durable Object via getTcpPort)
// for R2 state restore/snapshot, dorks-bridge lifecycle, health/inspect probes, and unmodified `agy acp` sign-in.
import { createHash, createHmac, randomBytes } from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const CONTROL_PORT = Number(process.env.CONTAINER_CONTROL_PORT || 4749);
const AGENT_USER = process.env.AGENT_USER ?? "agent";
const AGENT_HOME = resolve(process.env.AGENT_HOME || "/home/agent");
const STATE_DIR = resolve(process.env.DORKS_STATE_DIR || "/var/lib/dorks-bridge");
const WORK_DIR = resolve(process.env.DORKS_WORKDIR || join(AGENT_HOME, "work"));
const BRIDGE_BIN = process.env.DORKS_BRIDGE_BIN || "/usr/local/bin/dorks-bridge";
const AGY_BIN = process.env.AGY_BIN || "/usr/local/bin/agy";
const CONTAINER_MODE = process.env.DORKS_CONTAINER_MODE || "session";

const MAX_ARCHIVE_BYTES = 128 * 1024 * 1024;
const MAX_JSON_BYTES = 256 * 1024;
const BRIDGE_STOP_TIMEOUT_MS = 10_000;
const SIGTERM_STOP_TIMEOUT_MS = 6_000;
const SIGN_IN_TTL_SECONDS = 16 * 60;

const startedAt = Date.now();
const isRoot = typeof process.getuid === "function" && process.getuid() === 0;

/** Runtime state for the bridge process (session mode). */
let bridgeProc = null;
let bridgeExitCode = null;
let bridgeExitSignal = null;
let stateRestored = false;
let stoppedAndSnapshotted = false;
let shuttingDown = false;
let sessionEnv = {
  DORK_ID: process.env.DORK_ID || "",
  BRIDGE_SECRET: process.env.BRIDGE_SECRET || "",
  DORKS_TRANSPORT: process.env.DORKS_TRANSPORT || "s2",
  DORKS_WORKER_URL: process.env.DORKS_WORKER_URL || "",
};

/** Runtime state for an in-flight Antigravity Google sign-in (agy-sign-in mode). */
let agySignIn = null;

const log = (...args) => console.log("[dorks-container]", ...args);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function runFile(cmd, args, opts = {}) {
  return new Promise((resolvePromise, reject) => {
    execFile(cmd, args, { maxBuffer: 16 * 1024 * 1024, ...opts }, (err, stdout, stderr) => {
      if (err) {
        const detail = typeof stderr === "string" ? stderr.trim() : stderr?.toString("utf8").trim() || "";
        reject(new Error(`${cmd} failed: ${err.message}${detail ? ` (${detail.slice(0, 300)})` : ""}`));
      } else {
        resolvePromise({ stdout, stderr });
      }
    });
  });
}

function agentUidGid() {
  if (!isRoot || !AGENT_USER) return null;
  try {
    const out = readFileSync("/etc/passwd", "utf8");
    for (const line of out.split("\n")) {
      const parts = line.split(":");
      if (parts[0] === AGENT_USER && parts[2] && parts[3]) {
        return { uid: Number(parts[2]), gid: Number(parts[3]) };
      }
    }
  } catch {
    // fallback below
  }
  return null;
}

async function chownAgent(dir) {
  const id = agentUidGid();
  if (!id || !existsSync(dir)) return;
  await runFile("chown", ["-R", `${id.uid}:${id.gid}`, dir]);
}

function ensureDirectories() {
  mkdirSync(STATE_DIR, { recursive: true, mode: isRoot && AGENT_USER ? 0o711 : 0o700 });
  mkdirSync(AGENT_HOME, { recursive: true, mode: 0o755 });
  mkdirSync(WORK_DIR, { recursive: true, mode: 0o755 });
}

async function readBody(req, limitBytes) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > limitBytes) {
      const err = new Error(`request body exceeds ${limitBytes} bytes`);
      err.status = 413;
      throw err;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJsonBody(req) {
  const buf = await readBody(req, MAX_JSON_BYTES);
  if (!buf.length) return {};
  try {
    const parsed = JSON.parse(buf.toString("utf8"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    const err = new Error("invalid JSON body");
    err.status = 400;
    throw err;
  }
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
  res.end(body);
}

// ---------------------------------------------------------------- R2 state archive (tar.gz)

/** Files/dirs excluded from R2 state archives: credentials re-injected by `configure`, sockets, lockfiles, and caches. */
const STATE_EXCLUDES = ["claude-mcp.json", "devin-credentials*", "*.sock", "*.lock"];
const HOME_EXCLUDES = [
  ".gemini/antigravity-cli/antigravity-oauth-token",
  ".gemini/config/mcp_config.json",
  ".gemini/antigravity-cli/cache",
  ".gemini/antigravity-cli/crashes",
  ".gemini/antigravity-cli/log",
  ".gemini/antigravity-cli/bin",
  ".gemini/antigravity-cli/builtin",
  ".claude/.credentials.json",
  ".claude/debug",
  ".claude/cache",
  ".claude/statsig",
  ".codex/auth.json",
  "*.sock",
  "*.lock",
];
const HOME_PERSIST_ENTRIES = [".gemini", ".claude", ".codex"];

const workInsideHome = WORK_DIR === join(AGENT_HOME, "work");

/**
 * Packs persistent coordinator state (`state/`, `home/{.gemini,.claude,.codex,work}` and optional `work/`) into a
 * `.tar.gz` Buffer. Returns `null` when there is nothing to archive yet.
 */
async function createStateArchive() {
  const tmp = mkdtempSync(join(tmpdir(), "dorks-pack-"));
  const tarPath = join(tmp, "state.tar");
  const gzPath = `${tarPath}.gz`;
  let appended = false;

  const appendDir = async (dir, prefix, entries, excludes) => {
    if (!existsSync(dir)) return;
    const present = entries ? entries.filter((e) => existsSync(join(dir, e))) : readdirSync(dir);
    if (!present.length) return;
    const args = [
      appended ? "-rf" : "-cf",
      tarPath,
      "--ignore-failed-read",
      "--warning=no-file-changed",
      `--transform=flags=r;s,^,${prefix}/,`,
      ...excludes.flatMap((pattern) => ["--exclude", pattern]),
      "-C",
      dir,
      ...present,
    ];
    await runFile("tar", args);
    appended = true;
  };

  try {
    await appendDir(STATE_DIR, "state", null, STATE_EXCLUDES);
    const homeEntries = workInsideHome ? [...HOME_PERSIST_ENTRIES, "work"] : HOME_PERSIST_ENTRIES;
    await appendDir(AGENT_HOME, "home", homeEntries, HOME_EXCLUDES);
    if (!workInsideHome) await appendDir(WORK_DIR, "work", null, ["*.sock", "*.lock"]);
    if (!appended) return null;
    await runFile("gzip", ["-n", "-6", tarPath]);
    return readFileSync(gzPath);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** Validates archive paths before extraction so a corrupted or untrusted archive can never escape its target dirs. */
async function assertSafeTarGz(gzPath) {
  const { stdout } = await runFile("tar", ["-tzf", gzPath]);
  for (const raw of stdout.split("\n")) {
    const entry = raw.trim();
    if (!entry) continue;
    const normalized = entry.replace(/^\.\//, "");
    if (normalized.startsWith("/") || normalized.split("/").includes("..")) {
      throw new Error(`unsafe archive path: ${entry}`);
    }
    const top = normalized.split("/")[0];
    if (top !== "state" && top !== "home" && top !== "work") {
      throw new Error(`unexpected archive root: ${entry}`);
    }
  }
}

function mergeTree(src, dst) {
  if (!existsSync(src)) return;
  mkdirSync(dst, { recursive: true });
  for (const entry of readdirSync(src)) {
    cpSync(join(src, entry), join(dst, entry), { recursive: true, force: true, verbatimSymlinks: true, preserveTimestamps: true });
  }
}

/** Restores a `.tar.gz` state archive into `STATE_DIR`, `AGENT_HOME` and `WORK_DIR`, preserving ownership. */
async function restoreStateArchive(buf) {
  if (!buf.length) return;
  ensureDirectories();
  const tmp = mkdtempSync(join(tmpdir(), "dorks-restore-"));
  const gzPath = join(tmp, "state.tar.gz");
  const extractDir = join(tmp, "out");
  try {
    writeFileSync(gzPath, buf, { mode: 0o600 });
    await assertSafeTarGz(gzPath);
    mkdirSync(extractDir, { mode: 0o700 });
    await runFile("tar", ["-xzf", gzPath, "--no-same-owner", "-C", extractDir]);
    mergeTree(join(extractDir, "state"), STATE_DIR);
    mergeTree(join(extractDir, "home"), AGENT_HOME);
    if (!workInsideHome) mergeTree(join(extractDir, "work"), WORK_DIR);
    if (isRoot && AGENT_USER) {
      chmodSync(STATE_DIR, 0o711);
      await chownAgent(AGENT_HOME);
      if (!workInsideHome) await chownAgent(WORK_DIR);
    }
    stateRestored = true;
    log(`restored state archive (${buf.length} bytes)`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------- Bridge process lifecycle

function writeBridgeSecretFile(secret) {
  const dir = isRoot && existsSync("/run") ? "/run" : tmpdir();
  const file = join(dir, `dorks-bridge-secret-${randomBytes(8).toString("hex")}`);
  writeFileSync(file, secret, { mode: 0o400 });
  return file;
}

async function startBridge(overrideEnv = {}) {
  if (overrideEnv && typeof overrideEnv === "object") {
    for (const key of ["DORK_ID", "BRIDGE_SECRET", "DORKS_TRANSPORT", "DORKS_WORKER_URL"]) {
      if (typeof overrideEnv[key] === "string" && overrideEnv[key]) sessionEnv[key] = overrideEnv[key];
    }
  }
  if (bridgeProc && bridgeProc.exitCode === null && !bridgeProc.killed) {
    return { ok: true, alreadyRunning: true, pid: bridgeProc.pid };
  }
  if (!sessionEnv.DORK_ID || !sessionEnv.BRIDGE_SECRET || !sessionEnv.DORKS_WORKER_URL) {
    const err = new Error("DORK_ID, BRIDGE_SECRET, and DORKS_WORKER_URL are required to start dorks-bridge");
    err.status = 400;
    throw err;
  }
  ensureDirectories();
  if (isRoot && AGENT_USER) await chownAgent(WORK_DIR);

  const secretFile = writeBridgeSecretFile(sessionEnv.BRIDGE_SECRET);
  const childEnv = { ...process.env };
  delete childEnv.BRIDGE_SECRET;
  delete childEnv.DORKS_CONTAINER_MODE;
  childEnv.DORK_ID = sessionEnv.DORK_ID;
  childEnv.BRIDGE_SECRET_FILE = secretFile;
  childEnv.DORKS_TRANSPORT = sessionEnv.DORKS_TRANSPORT || "s2";
  childEnv.DORKS_WORKER_URL = sessionEnv.DORKS_WORKER_URL;
  childEnv.DORKS_STATE_DIR = STATE_DIR;
  childEnv.DORKS_WORKDIR = WORK_DIR;
  if (isRoot && AGENT_USER) {
    childEnv.CLAUDE_RUN_AS = AGENT_USER;
  } else {
    delete childEnv.CLAUDE_RUN_AS;
    childEnv.HOME = AGENT_HOME;
  }

  bridgeExitCode = null;
  bridgeExitSignal = null;
  stoppedAndSnapshotted = false;

  const proc = spawn(BRIDGE_BIN, [], {
    env: childEnv,
    stdio: ["ignore", "inherit", "inherit"],
  });
  bridgeProc = proc;
  proc.once("exit", (code, signal) => {
    bridgeExitCode = code;
    bridgeExitSignal = signal;
    if (bridgeProc === proc) bridgeProc = null;
    try {
      if (existsSync(secretFile)) unlinkSync(secretFile);
    } catch {
      // bridge already unlinked it
    }
    log(`dorks-bridge exited (code=${code}, signal=${signal})`);
  });
  proc.once("error", (err) => {
    log(`dorks-bridge spawn error: ${err.message}`);
    if (bridgeProc === proc) bridgeProc = null;
  });
  log(`started dorks-bridge (pid=${proc.pid}, dork=${sessionEnv.DORK_ID.slice(0, 8)})`);
  return { ok: true, alreadyRunning: false, pid: proc.pid };
}

async function stopBridge(timeoutMs = BRIDGE_STOP_TIMEOUT_MS) {
  const proc = bridgeProc;
  if (!proc || proc.exitCode !== null) return;
  await new Promise((resolveStop) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveStop();
    };
    proc.once("exit", done);
    const timer = setTimeout(() => {
      try {
        proc.kill("SIGKILL");
      } catch {
        // already dead
      }
      setTimeout(done, 500);
    }, timeoutMs);
    try {
      proc.kill("SIGTERM");
    } catch {
      done();
    }
  });
}

// ---------------------------------------------------------------- Antigravity Google sign-in (`agy acp`)

function resolveAgyBin() {
  if (existsSync(AGY_BIN)) return AGY_BIN;
  return "agy";
}

function cleanupAgySignIn() {
  if (!agySignIn) return;
  const cur = agySignIn;
  agySignIn = null;
  clearTimeout(cur.timer);
  try {
    cur.proc.kill("SIGTERM");
  } catch {
    // ignore
  }
  rmSync(cur.dir, { recursive: true, force: true });
}

async function startAgySignIn() {
  cleanupAgySignIn();
  const dir = mkdtempSync(join(tmpdir(), "dorks-agy-signin-"));
  const home = join(dir, "home");
  const binDir = join(dir, "bin");
  const linkFile = join(dir, "link");
  mkdirSync(home, { recursive: true, mode: 0o700 });
  mkdirSync(binDir, { recursive: true, mode: 0o755 });

  // Stub browser opener: captures the Google OAuth consent URL that `agy` tries to open.
  const opener = `#!/bin/sh\nfor a; do u="$a"; done\nprintf '%s' "$u" > ${JSON.stringify(linkFile)}\n`;
  for (const name of ["open", "xdg-open"]) {
    const p = join(binDir, name);
    writeFileSync(p, opener, { mode: 0o755 });
    chmodSync(p, 0o755);
  }

  let stdoutTail = "";
  let stderrTail = "";
  const childEnv = {
    ...process.env,
    HOME: home,
    PATH: `${binDir}:${process.env.PATH || "/usr/local/bin:/usr/bin:/bin"}`,
    BROWSER: join(binDir, "open"),
    DBUS_SESSION_BUS_ADDRESS: "unix:path=/nonexistent/dorks-no-keyring",
  };
  // Headless `agy acp --login` prints a Google OAuth link and reads the pasted callback URL or auth code on stdin.
  delete childEnv.DISPLAY;
  delete childEnv.WAYLAND_DISPLAY;

  const proc = spawn(resolveAgyBin(), ["acp", "--login"], {
    cwd: home,
    env: childEnv,
    stdio: ["pipe", "pipe", "pipe"],
  });
  proc.stdout.on("data", (chunk) => {
    stdoutTail = (stdoutTail + chunk.toString("utf8")).slice(-4000);
  });
  proc.stderr.on("data", (chunk) => {
    stderrTail = (stderrTail + chunk.toString("utf8")).slice(-4000);
  });

  const timer = setTimeout(() => cleanupAgySignIn(), SIGN_IN_TTL_SECONDS * 1000);
  agySignIn = { dir, home, linkFile, proc, timer, mode: "stdin", getOut: () => stdoutTail, getErr: () => stderrTail };

  const extractGoogleUrl = () => {
    if (existsSync(linkFile)) {
      const fromFile = readFileSync(linkFile, "utf8").trim();
      if (fromFile.startsWith("https://accounts.google.com/")) return fromFile;
    }
    const m = /https:\/\/accounts\.google\.com\/[^\s"'<>]+/.exec(stdoutTail);
    return m ? m[0] : "";
  };

  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    const url = extractGoogleUrl();
    if (url) {
      const redirectUri = new URL(url).searchParams.get("redirect_uri") || "";
      agySignIn.mode = /^http:\/\/(localhost|127\.0\.0\.1):\d+\//.test(redirectUri) ? "localhost" : "stdin";
      return { url };
    }
    if (proc.exitCode !== null) break;
    await sleep(200);
  }
  const detail = `${stderrTail} ${stdoutTail}`.replace(/\s+/g, " ").trim().slice(0, 400);
  cleanupAgySignIn();
  const err = new Error(`The Antigravity CLI did not start the Google sign-in.${detail ? ` (${detail})` : ""}`);
  err.status = 502;
  throw err;
}

async function finishAgySignIn(callbackInput) {
  if (!agySignIn) {
    const err = new Error("No Google sign-in is waiting. Press Sign in again.");
    err.status = 409;
    throw err;
  }
  if (typeof callbackInput !== "string" || !callbackInput.trim() || callbackInput.length > 8192 || /[\r\n]/.test(callbackInput)) {
    const err = new Error("Invalid callback URL or authorization code.");
    err.status = 400;
    throw err;
  }
  const cur = agySignIn;
  const tokenFile = join(cur.home, ".gemini", "antigravity-cli", "antigravity-oauth-token");
  const value = callbackInput.trim();

  if (cur.mode === "localhost") {
    if (!/^http:\/\/(localhost|127\.0\.0\.1):\d+\//.test(value)) {
      const err = new Error("Invalid callback URL.");
      err.status = 400;
      throw err;
    }
    try {
      // Deliver the OAuth redirect to agy's localhost listener inside this container.
      await fetch(value, { signal: AbortSignal.timeout(30_000), redirect: "manual" });
    } catch (e) {
      cleanupAgySignIn();
      const err = new Error(`Could not reach the Antigravity CLI listener: ${e instanceof Error ? e.message : String(e)}`);
      err.status = 502;
      throw err;
    }
  } else {
    // Hand the pasted callback URL or authorization code to `agy acp --login` on stdin.
    try {
      cur.proc.stdin.write(`${value}\n`);
      cur.proc.stdin.end();
    } catch (e) {
      cleanupAgySignIn();
      const err = new Error(`Could not deliver the sign-in code to the Antigravity CLI: ${e instanceof Error ? e.message : String(e)}`);
      err.status = 502;
      throw err;
    }
  }

  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (existsSync(tokenFile) && statSync(tokenFile).size > 0) break;
    if (cur.mode === "stdin" && cur.proc.exitCode !== null) break;
    await sleep(200);
  }

  if (!existsSync(tokenFile) || statSync(tokenFile).size === 0) {
    const out = `${cur.getErr()} ${cur.getOut()}`;
    const m = /"message"\s*:\s*"([^"]{1,200})"/.exec(out)?.[1] ?? /(?:login failed|error):\s*([^\n]{1,200})/i.exec(out)?.[1];
    cleanupAgySignIn();
    const err = new Error(m ? `The Google sign-in did not finish: ${m.trim()}` : "The Google sign-in did not finish. Press Try again.");
    err.status = 502;
    throw err;
  }

  let modelsOutput = "";
  try {
    const { stdout } = await runFile(resolveAgyBin(), ["models"], {
      cwd: cur.home,
      env: {
        ...process.env,
        HOME: cur.home,
        DBUS_SESSION_BUS_ADDRESS: "unix:path=/nonexistent/dorks-no-keyring",
      },
      timeout: 30_000,
    });
    modelsOutput = stdout;
  } catch {
    // models listing is best-effort
  }

  const token = readFileSync(tokenFile, "utf8").trim();
  cleanupAgySignIn();
  return { token, modelsOutput };
}

/** Decodes an Antigravity token stored as text or base64, matching infra/bridge antigravity.ts. */
function decodeAgyToken(value) {
  const compact = value.replace(/\s+/g, "");
  if (/^[A-Za-z0-9+/]+={0,2}$/.test(compact) && compact.length % 4 === 0 && !/^[[{]/.test(value)) {
    const raw = Buffer.from(compact, "base64");
    if (raw.length && raw.toString("base64") === compact) return raw;
  }
  return Buffer.from(value, "utf8");
}

/** Runs unmodified `agy usage --json` (zero tokens) in an ephemeral home that is always removed afterwards. */
async function runAgyUsage(token) {
  if (typeof token !== "string" || !token.trim() || token.length > 65_536) {
    const err = new Error("Invalid Antigravity token.");
    err.status = 400;
    throw err;
  }
  const dir = mkdtempSync(join(tmpdir(), "dorks-agy-usage-"));
  const home = join(dir, "home");
  const cliDir = join(home, ".gemini", "antigravity-cli");
  try {
    mkdirSync(cliDir, { recursive: true, mode: 0o700 });
    writeFileSync(join(cliDir, "antigravity-oauth-token"), decodeAgyToken(token.trim()), { mode: 0o600 });
    const { stdout } = await runFile(resolveAgyBin(), ["usage", "--json"], {
      cwd: home,
      env: {
        ...process.env,
        HOME: home,
        DBUS_SESSION_BUS_ADDRESS: "unix:path=/nonexistent/dorks-no-keyring",
      },
      timeout: 20_000,
    });
    return { stdout };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------- SIGTERM safety-net R2 upload

function signBridgeRequest(secret, method, path, bodyBytes, ts = Date.now()) {
  const digest = createHash("sha256").update(bodyBytes).digest("hex");
  const msg = `bridge|${ts}|${method.toUpperCase()} ${path} ${digest}`;
  const proof = createHmac("sha256", secret).update(msg).digest("hex");
  return `DorksBridge ${ts}.${proof}`;
}

async function pushFallbackArchive() {
  if (CONTAINER_MODE !== "session" || stoppedAndSnapshotted) return;
  if (!sessionEnv.DORK_ID || !sessionEnv.BRIDGE_SECRET || !sessionEnv.DORKS_WORKER_URL) return;
  try {
    const archive = await createStateArchive();
    if (!archive) return;
    const workerUrl = sessionEnv.DORKS_WORKER_URL.replace(/\/+$/, "");
    const path = `/v1/bridge/${encodeURIComponent(sessionEnv.DORK_ID)}/state-archive`;
    const auth = signBridgeRequest(sessionEnv.BRIDGE_SECRET, "PUT", path, archive);
    const res = await fetch(`${workerUrl}${path}`, {
      method: "PUT",
      headers: { authorization: auth, "content-type": "application/gzip" },
      body: archive,
      signal: AbortSignal.timeout(10_000),
    });
    log(`fallback state push: HTTP ${res.status} (${archive.length} bytes)`);
  } catch (e) {
    log(`fallback state push failed: ${e instanceof Error ? e.message : String(e)}`);
  }
}

// ---------------------------------------------------------------- HTTP control server

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://localhost:${CONTROL_PORT}`);
  const method = req.method || "GET";
  try {
    if (method === "GET" && url.pathname === "/health") {
      return sendJson(res, 200, {
        ok: true,
        mode: CONTAINER_MODE,
        bridgeRunning: !!(bridgeProc && bridgeProc.exitCode === null),
        bridgePid: bridgeProc?.pid ?? null,
        stateRestored,
      });
    }

    if (method === "GET" && url.pathname === "/inspect") {
      return sendJson(res, 200, {
        mode: CONTAINER_MODE,
        bridgeRunning: !!(bridgeProc && bridgeProc.exitCode === null),
        bridgePid: bridgeProc?.pid ?? null,
        bridgeExitCode,
        bridgeExitSignal,
        transport: sessionEnv.DORKS_TRANSPORT || "s2",
        stateRestored,
        uptimeMs: Date.now() - startedAt,
      });
    }

    if (method === "POST" && url.pathname === "/restore") {
      const buf = await readBody(req, MAX_ARCHIVE_BYTES);
      await restoreStateArchive(buf);
      return sendJson(res, 200, { ok: true, bytes: buf.length });
    }

    if (method === "POST" && url.pathname === "/start-bridge") {
      const body = await readJsonBody(req);
      const result = await startBridge(body.env);
      return sendJson(res, 200, result);
    }

    if (method === "POST" && url.pathname === "/stop") {
      await stopBridge(BRIDGE_STOP_TIMEOUT_MS);
      const archive = await createStateArchive();
      stoppedAndSnapshotted = true;
      if (!archive) {
        res.writeHead(204);
        res.end();
        return;
      }
      res.writeHead(200, { "content-type": "application/gzip", "content-length": archive.length });
      res.end(archive);
      return;
    }

    if (method === "POST" && url.pathname === "/agy/sign-in/start") {
      const result = await startAgySignIn();
      return sendJson(res, 200, result);
    }

    if (method === "POST" && url.pathname === "/agy/sign-in/finish") {
      const body = await readJsonBody(req);
      const result = await finishAgySignIn(body.callback);
      return sendJson(res, 200, result);
    }

    if (method === "POST" && url.pathname === "/agy/sign-in/cancel") {
      cleanupAgySignIn();
      return sendJson(res, 200, { ok: true });
    }

    if (method === "POST" && url.pathname === "/agy/usage") {
      const body = await readJsonBody(req);
      const result = await runAgyUsage(body.token);
      return sendJson(res, 200, result);
    }

    sendJson(res, 404, { error: "not found" });
  } catch (e) {
    const status = typeof e?.status === "number" ? e.status : 500;
    const message = e instanceof Error ? e.message : String(e);
    log(`control ${method} ${url.pathname} -> ${status}: ${message}`);
    sendJson(res, status, { error: message });
  }
});

async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  log(`received ${signal}, shutting down`);
  cleanupAgySignIn();
  await stopBridge(SIGTERM_STOP_TIMEOUT_MS);
  await pushFallbackArchive();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

ensureDirectories();
server.listen(CONTROL_PORT, "0.0.0.0", () => {
  log(`control server listening on :${CONTROL_PORT} (mode=${CONTAINER_MODE})`);
});
