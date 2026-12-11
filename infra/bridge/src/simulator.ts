// A Linux worker's hosted iOS simulator (docs/mac-workers.md, "Simulators on Linux"): the simulator_* MCP tools (mcp.ts) lease one from
// Limrun through the Worker (the bridge's `simulator` op: the team's Limrun key stays there), then drive it with what Limrun scopes to that
// one instance: its MCP server (tap, type, swipe, screenshots, recordings, logs) and its device API (installing an app).
import { execFile } from "node:child_process";
import { mkdirSync, statSync, writeFileSync, readFileSync, rmSync, mkdtempSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";

export type Lease = { instanceId: string; model: string; apiUrl: string; token: string; mcpUrl: string; streamUrl: string | null; expiresAt: number };

export type McpContent = { type: string; text?: string; data?: string; mimeType?: string };

const PROTOCOL = "2025-06-18";

/** One MCP session per instance URL, opened on first use (initialize, then notifications/initialized). */
const sessions = new Map<string, Promise<string | null>>();
let nextId = 1;

async function post(url: string, token: string, body: object, session: string | null, timeoutMs = 120_000) {
  const res = await fetch(url, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": PROTOCOL,
      ...(session ? { "mcp-session-id": session } : {}),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  return res;
}

/** The JSON-RPC answer with `id` from a JSON body or a server-sent event stream. */
export async function readAnswer(res: Response, id: number): Promise<{ result?: unknown; error?: { message?: string } }> {
  const text = await res.text();
  if ((res.headers.get("content-type") ?? "").includes("text/event-stream")) {
    for (const block of text.split(/\r?\n\r?\n/)) {
      const data = block
        .split(/\r?\n/)
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5).trimStart())
        .join("\n");
      if (!data) continue;
      try {
        const msg = JSON.parse(data) as { id?: number; result?: unknown; error?: { message?: string } };
        if (msg.id === id) return msg;
      } catch {
        // not JSON: skip
      }
    }
    throw new Error("Limrun's simulator sent no answer");
  }
  return JSON.parse(text);
}

async function openSession(lease: Lease): Promise<string | null> {
  const id = nextId++;
  const res = await post(
    lease.mcpUrl,
    lease.token,
    { jsonrpc: "2.0", id, method: "initialize", params: { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: "dorks-bridge", version: "1" } } },
    null,
    30_000,
  );
  if (!res.ok) throw new Error(`Limrun's simulator refused the connection (HTTP ${res.status})`);
  const session = res.headers.get("mcp-session-id");
  await readAnswer(res, id);
  await post(lease.mcpUrl, lease.token, { jsonrpc: "2.0", method: "notifications/initialized" }, session, 30_000).then((r) => r.body?.cancel());
  return session;
}

/** Calls one of the instance's MCP methods (tools/list, tools/call), opening a session first and once more if it expired. */
export async function simulatorMcp(lease: Lease, method: string, params: object, retry = true): Promise<unknown> {
  const key = `${lease.mcpUrl}|${lease.token}`;
  let session = sessions.get(key);
  if (!session) {
    session = openSession(lease);
    sessions.set(key, session);
    session.catch(() => sessions.delete(key));
  }
  const id = nextId++;
  const res = await post(lease.mcpUrl, lease.token, { jsonrpc: "2.0", id, method, params }, await session);
  if ((res.status === 404 || res.status === 400) && retry) {
    sessions.delete(key);
    return simulatorMcp(lease, method, params, false);
  }
  if (!res.ok) throw new Error(`Limrun's simulator answered HTTP ${res.status}`);
  const msg = await readAnswer(res, id);
  if (msg.error) throw new Error(`Limrun: ${msg.error.message ?? "the call failed"}`);
  return msg.result;
}

export const forgetSessions = () => sessions.clear();

const run = (cmd: string, args: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv; timeout?: number } = {}) =>
  new Promise<string>((resolve, reject) =>
    execFile(cmd, args, { cwd: opts.cwd, env: opts.env ?? process.env, timeout: opts.timeout ?? 300_000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) =>
      err
        ? reject(
            new Error(
              `${cmd} failed: ${String(stderr || err.message)
                .trim()
                .split("\n")
                .slice(-3)
                .join(" ")
                .slice(0, 400)}`,
            ),
          )
        : resolve(String(stdout)),
    ),
  );

/** An app to upload: a .zip, .tar.gz or .ipa as it is, an .app folder zipped first (into a temporary file the caller removes). */
export async function packApp(path: string): Promise<{ file: string; name: string; temp: string | null }> {
  const st = statSync(path);
  if (st.isFile()) {
    if (!/\.(zip|tar\.gz|tgz|ipa)$/i.test(path)) throw new Error("Pass an .app folder, or a .zip, .tar.gz or .ipa of a simulator build.");
    return { file: path, name: basename(path), temp: null };
  }
  if (!st.isDirectory() || !/\.app\/?$/.test(path)) throw new Error("Pass an .app folder (a simulator build), or a .zip or .tar.gz of one.");
  const temp = mkdtempSync(join(tmpdir(), "dorks-sim-"));
  const app = basename(path.replace(/\/$/, ""));
  const out = join(temp, `${app}.tar.gz`);
  await run("tar", ["-czf", out, "-C", dirname(path.replace(/\/$/, "")), app]);
  return { file: out, name: `${app}.tar.gz`, temp };
}

/** Uploads a build to the signed URL the Worker made (Limrun's asset storage). */
export async function uploadApp(uploadUrl: string, file: string) {
  const body = readFileSync(file);
  const res = await fetch(uploadUrl, { method: "PUT", headers: { "content-type": "application/octet-stream" }, body, signal: AbortSignal.timeout(600_000) });
  if (res.status !== 200) throw new Error(`The upload to Limrun failed (HTTP ${res.status}).`);
}

const SDK = "@limrun/api@0.92.0";
const INSTALL = `import { Ios } from "@limrun/api";
const c = await Ios.createInstanceClient({ apiUrl: process.env.LIM_API_URL, token: process.env.LIM_TOKEN, logLevel: "none" });
try {
  const r = await c.installApp(process.env.LIM_APP_URL, { launchMode: "ForegroundIfRunning", timeoutMs: 240000 });
  console.log(JSON.stringify(r ?? {}));
} finally {
  c.disconnect();
}
process.exit(0);`;

/**
 * Installs and opens an uploaded build on the leased simulator with Limrun's own device client (its SDK, installed once into the
 * bridge's cache: the simulator's MCP server has no install). Only the instance's token is used.
 */
export async function installApp(lease: Lease, appUrl: string, cacheDir = join(homedir(), ".cache", "dorks-limrun")): Promise<string> {
  mkdirSync(cacheDir, { recursive: true });
  const script = join(cacheDir, "install.mjs");
  writeFileSync(script, INSTALL);
  try {
    statSync(join(cacheDir, "node_modules", "@limrun", "api", "package.json"));
  } catch {
    await run("npm", ["install", "--prefix", cacheDir, "--no-audit", "--no-fund", "--silent", SDK], { timeout: 300_000 });
  }
  const env = { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? homedir(), LIM_API_URL: lease.apiUrl, LIM_TOKEN: lease.token, LIM_APP_URL: appUrl };
  return run(process.execPath, [script], { cwd: cacheDir, env, timeout: 300_000 });
}

export const removeTemp = (dir: string | null) => {
  if (dir) rmSync(dir, { recursive: true, force: true });
};
